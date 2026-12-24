use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpListener;

use crate::db::repo::{NewAccountRecord, NewAttachmentRecord, NewMessageRecord};
use crate::db::search::search_messages_fts;
use crate::db::Database;
use crate::mail::imap_client::{discover_and_store_folders, open_imap_session};
use crate::mail::imap_worker::{format_imap_uid_chunks, sync_single_folder, SyncManager};
use crate::mail::proxy_dial::{normalize_app_password, parse_proxy_spec_to_url};
use crate::mail::smtp_router::OutboxRouter;
use crate::models::{BulkDeleteMessagesInput, MarkAllReadInput, SendEmailInput};
use crate::privacy::img_proxy::fetch_remote_image_stripped;
use crate::security::file_crypto::FileCrypto;
use crate::security::vault::{AccountSecret, MemoryVault, VaultStore};

fn temp_test_dir(tag: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "openmail-test-{tag}-{}",
        uuid::Uuid::new_v4().simple()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn sqlcipher_prevents_plain_sqlite_access_and_hides_plaintext() {
    let dir = temp_test_dir("sqlcipher");
    let db_path = dir.join("mail.db");
    let vault = MemoryVault::new();
    let master = vault.get_or_create_master_key().unwrap();
    let crypto = FileCrypto::derive_from_master(&master).unwrap();

    let db = Database::open_encrypted(&db_path, &master).unwrap();
    let cred_key = vault
        .save_account_secret(
            "acc-test-163",
            &AccountSecret {
                password: Some("SUPER_SECRET_AUTH_CODE_9988".to_string()),
                access_token: None,
                refresh_token: None,
                expires_at: None,
            },
        )
        .unwrap();
    assert_eq!(cred_key, "openmail:acc-test-163");

    db.insert_or_update_account(&NewAccountRecord {
        id: "acc-test-163".to_string(),
        display_name: "Test 163".to_string(),
        email: "tester@163.com".to_string(),
        provider: "netease163".to_string(),
        auth_type: "app_password".to_string(),
        credential_key: cred_key,
        imap_host: "imap.163.com".to_string(),
        imap_port: 993,
        smtp_host: "smtp.163.com".to_string(),
        smtp_port: 465,
        proxy_url: None,
        auto_append_sent: true,
        signature: "Best".to_string(),
        color_hex: "#e11d48".to_string(),
    })
    .unwrap();

    let body_path = dir.join("bodies").join("msg1.enc");
    crypto
        .write_encrypted_file(&body_path, b"<p>TopSecretBodyMarker_XYZ</p>")
        .unwrap();
    drop(db);

    // 1. Plain SQLite connection WITHOUT PRAGMA key must fail
    let plain_conn = rusqlite::Connection::open(&db_path).unwrap();
    let res: Result<i64, _> =
        plain_conn.query_row("SELECT count(*) FROM accounts", [], |r| r.get(0));
    assert!(res.is_err(), "Unencrypted SQLite must NOT read SQLCipher mail.db");

    // 2. Raw disk bytes must contain neither password nor encrypted HTML body plaintext
    let db_bytes = std::fs::read(&db_path).unwrap();
    assert!(
        !db_bytes
            .windows(b"tester@163.com".len())
            .any(|w| w == b"tester@163.com"),
        "Database must be encrypted on disk"
    );
    assert!(
        !db_bytes
            .windows(b"SUPER_SECRET_AUTH_CODE_9988".len())
            .any(|w| w == b"SUPER_SECRET_AUTH_CODE_9988"),
        "Credential secret must never exist in DB"
    );
    let body_bytes = std::fs::read(&body_path).unwrap();
    assert!(
        !body_bytes
            .windows(b"TopSecretBodyMarker_XYZ".len())
            .any(|w| w == b"TopSecretBodyMarker_XYZ"),
        "HTML body file must be encrypted on disk"
    );

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn fts5_search_across_10000_bilingual_messages_under_50ms() {
    let dir = temp_test_dir("fts5-bench");
    let db_path = dir.join("mail.db");
    let vault = MemoryVault::new();
    let master = vault.get_or_create_master_key().unwrap();
    let db = Database::open_encrypted(&db_path, &master).unwrap();

    {
        let mut conn = db.lock().unwrap();
        let tx = conn.transaction().unwrap();
        for i in 0..10_000usize {
            let acc_idx = i % 6;
            let acc_id = format!("acc-{acc_idx}");
            let msg_id = format!("msg-{i}");
            let subject = if i == 9_876 {
                "【电子发票】阿里云 1280 元账单已开具".to_string()
            } else if i == 5_432 {
                "openMail Windows 11 Mica 架构评审".to_string()
            } else {
                format!("Weekly Engineering Digest #{i}")
            };
            let body = if i == 9_876 {
                "订单号 2026120900812 对应的增值税电子普通发票可下载".to_string()
            } else {
                format!("Routine status update payload number {i} for team sync.")
            };

            tx.execute(
                "INSERT INTO messages (id, account_id, folder_role, uid, category, sender_name, sender_email, recipients_json, subject, snippet, body_text, received_at, is_unread, is_flagged, has_attachments)
                 VALUES (?1, ?2, 'inbox', ?3, 'primary', 'Sender', 'sender@example.com', '[]', ?4, '', ?5, ?6, 1, 0, 0)",
                rusqlite::params![msg_id, acc_id, i as i64, subject, body, 1_700_000_000i64 + i as i64],
            ).unwrap();
            let tokens = crate::db::search::build_cjk_search_tokens(&format!(
                "{subject} Sender sender@example.com {body}"
            ));
            tx.execute(
                "INSERT INTO messages_fts_cjk(message_id, tokens) VALUES (?1, ?2)",
                rusqlite::params![msg_id, tokens],
            )
            .unwrap();
        }
        tx.commit().unwrap();
    }

    let conn = db.lock().unwrap();
    let t0 = Instant::now();
    let cn_hits = search_messages_fts(&conn, "电子发票", 20).unwrap();
    let elapsed_cn = t0.elapsed();
    assert_eq!(cn_hits.len(), 1);
    assert_eq!(cn_hits[0].id, "msg-9876");
    assert!(
        elapsed_cn.as_millis() < 50,
        "Expected <50ms FTS5 Chinese search, got {}ms",
        elapsed_cn.as_millis()
    );

    let t1 = Instant::now();
    let en_hits = search_messages_fts(&conn, "Mica", 20).unwrap();
    let elapsed_en = t1.elapsed();
    assert_eq!(en_hits.len(), 1);
    assert_eq!(en_hits[0].id, "msg-5432");
    assert!(
        elapsed_en.as_millis() < 50,
        "Expected <50ms FTS5 English search, got {}ms",
        elapsed_en.as_millis()
    );

    drop(conn);
    drop(db);
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn imap_163_id_handshake_and_incremental_sync_preserves_credentials() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let seen_commands: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
    let seen_clone = seen_commands.clone();

    let raw_email = concat!(
        "From: =?UTF-8?B?5byg5LiJ?= <zhangsan@163.com>\r\n",
        "To: tester@163.com\r\n",
        "Subject: =?UTF-8?B?5rWL6K+V572R5piT5Y+R56Wo?=\r\n",
        "Message-ID: <test-msg-1@163.com>\r\n",
        "Content-Type: text/html; charset=utf-8\r\n",
        "\r\n",
        "<html><body><p>这是一封来自 163 模拟服务器的发票测试邮件。</p></body></html>\r\n"
    )
    .as_bytes()
    .to_vec();

    let server_task = tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.unwrap();
        socket.write_all(b"* OK Mock 163 IMAP Ready\r\n").await.unwrap();
        let (read_half, mut write_half) = socket.into_split();
        let mut reader = BufReader::new(read_half);
        let mut line = String::new();

        loop {
            line.clear();
            let n = reader.read_line(&mut line).await.unwrap();
            if n == 0 {
                break;
            }
            let trimmed = line.trim().to_string();
            seen_clone.lock().unwrap().push(trimmed.clone());
            let mut parts = trimmed.splitn(2, ' ');
            let tag = parts.next().unwrap_or("A0");
            let cmd = parts.next().unwrap_or("");
            let cmd_upper = cmd.to_ascii_uppercase();

            if cmd_upper.starts_with("LOGIN ") {
                write_half
                    .write_all(format!("{tag} OK LOGIN completed\r\n").as_bytes())
                    .await
                    .unwrap();
            } else if cmd_upper.starts_with("ID ") {
                write_half
                    .write_all(b"* ID (\"name\" \"163\" \"version\" \"1.0\")\r\n")
                    .await
                    .unwrap();
                write_half
                    .write_all(format!("{tag} OK ID completed\r\n").as_bytes())
                    .await
                    .unwrap();
            } else if cmd_upper.starts_with("LIST ") {
                write_half
                    .write_all(b"* LIST (\\HasNoChildren) \"/\" \"INBOX\"\r\n")
                    .await
                    .unwrap();
                write_half
                    .write_all(b"* LIST (\\HasNoChildren \\Sent) \"/\" \"Sent\"\r\n")
                    .await
                    .unwrap();
                write_half
                    .write_all(format!("{tag} OK LIST completed\r\n").as_bytes())
                    .await
                    .unwrap();
            } else if cmd_upper.starts_with("SELECT ") {
                let is_inbox = cmd.contains("INBOX");
                let exists = if is_inbox { 1 } else { 0 };
                write_half
                    .write_all(
                        format!(
                            "* {exists} EXISTS\r\n* OK [UIDVALIDITY 7788] UIDs valid\r\n* OK [UIDNEXT 102] Predicted next UID\r\n{tag} OK [READ-WRITE] SELECT completed\r\n"
                        )
                        .as_bytes(),
                    )
                    .await
                    .unwrap();
            } else if cmd_upper.starts_with("UID SEARCH") {
                if cmd_upper.contains("ALL") {
                    write_half.write_all(b"* SEARCH 101\r\n").await.unwrap();
                } else {
                    write_half.write_all(b"* SEARCH\r\n").await.unwrap();
                }
                write_half
                    .write_all(format!("{tag} OK UID SEARCH completed\r\n").as_bytes())
                    .await
                    .unwrap();
            } else if cmd_upper.starts_with("UID FETCH") {
                let header = format!("* 1 FETCH (UID 101 FLAGS () BODY[] {{{}}}\r\n", raw_email.len());
                write_half.write_all(header.as_bytes()).await.unwrap();
                write_half.write_all(&raw_email).await.unwrap();
                write_half.write_all(b")\r\n").await.unwrap();
                write_half
                    .write_all(format!("{tag} OK UID FETCH completed\r\n").as_bytes())
                    .await
                    .unwrap();
            } else if cmd_upper.starts_with("LOGOUT") {
                write_half
                    .write_all(format!("* BYE logging out\r\n{tag} OK LOGOUT completed\r\n").as_bytes())
                    .await
                    .unwrap();
                break;
            } else {
                write_half
                    .write_all(format!("{tag} OK\r\n").as_bytes())
                    .await
                    .unwrap();
            }
        }
    });

    let dir = temp_test_dir("imap-163");
    let vault: Arc<dyn VaultStore> = Arc::new(MemoryVault::new());
    let master = vault.get_or_create_master_key().unwrap();
    let crypto = FileCrypto::derive_from_master(&master).unwrap();
    let db = Database::open_encrypted(&dir.join("mail.db"), &master).unwrap();

    let cred_key = vault
        .save_account_secret(
            "acc-163-mock",
            &AccountSecret {
                password: Some("AUTH_CODE_163".to_string()),
                access_token: None,
                refresh_token: None,
                expires_at: None,
            },
        )
        .unwrap();

    db.insert_or_update_account(&NewAccountRecord {
        id: "acc-163-mock".to_string(),
        display_name: "Mock 163".to_string(),
        email: "tester@163.com".to_string(),
        provider: "netease163".to_string(),
        auth_type: "app_password".to_string(),
        credential_key: cred_key,
        imap_host: "127.0.0.1".to_string(),
        imap_port: port,
        smtp_host: "127.0.0.1".to_string(),
        smtp_port: 2525,
        proxy_url: None,
        auto_append_sent: true,
        signature: "Sig".to_string(),
        color_hex: "#e11d48".to_string(),
    })
    .unwrap();
    let acc = db.get_account("acc-163-mock").unwrap();

    let (mut session, id_sent) = open_imap_session(&acc, &vault).await.unwrap();
    assert!(id_sent, "163 account must send IMAP ID");

    let folders = discover_and_store_folders(&mut session, &db, &acc.id)
        .await
        .unwrap();
    assert!(folders.iter().any(|(_, role)| role == "inbox"));

    let bodies_dir = dir.join("bodies");
    let added = sync_single_folder(&mut session, &db, &acc, "INBOX", "inbox", &bodies_dir, &crypto)
        .await
        .unwrap();
    assert_eq!(added, 1);
    let _ = session.logout().await;
    let _ = server_task.await;

    let cmds = seen_commands.lock().unwrap();
    let login_pos = cmds.iter().position(|c| c.contains("LOGIN")).unwrap();
    let id_pos = cmds
        .iter()
        .position(|c| c.contains("ID (\"name\" \"openMail\""))
        .expect("IMAP ID command must be sent");
    assert!(id_pos > login_pos, "IMAP ID must be sent right after LOGIN");

    // Verify Chinese subject & transaction classification stored cleanly + credentials intact
    let detail = db
        .get_message_detail("acc-163-mock:inbox:101", Some(&crypto))
        .unwrap();
    assert_eq!(detail.subject, "测试网易发票");
    assert_eq!(detail.category, "transactions");
    assert!(detail.body_html.contains("发票测试邮件"));
    assert_eq!(
        vault
            .load_account_secret("acc-163-mock")
            .unwrap()
            .password
            .as_deref(),
        Some("AUTH_CODE_163")
    );

    drop(db);
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn smtp_router_routes_account_and_appends_to_sent() {
    let smtp_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let smtp_port = smtp_listener.local_addr().unwrap().port();
    let imap_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let imap_port = imap_listener.local_addr().unwrap().port();

    let smtp_captured = Arc::new(Mutex::new(String::new()));
    let smtp_cap_clone = smtp_captured.clone();
    let smtp_task = tokio::spawn(async move {
        let (mut sock, _) = smtp_listener.accept().await.unwrap();
        sock.write_all(b"220 mock.smtp.163.com ESMTP\r\n").await.unwrap();
        let (rh, mut wh) = sock.into_split();
        let mut reader = BufReader::new(rh);
        let mut line = String::new();
        let mut in_data = false;

        loop {
            line.clear();
            let n = reader.read_line(&mut line).await.unwrap();
            if n == 0 {
                break;
            }
            if in_data {
                if line.trim_end() == "." {
                    in_data = false;
                    wh.write_all(b"250 2.0.0 OK queued\r\n").await.unwrap();
                } else {
                    smtp_cap_clone.lock().unwrap().push_str(&line);
                }
                continue;
            }
            let up = line.trim().to_ascii_uppercase();
            if up.starts_with("EHLO") {
                wh.write_all(b"250-mock.smtp.163.com\r\n250 AUTH PLAIN LOGIN\r\n")
                    .await
                    .unwrap();
            } else if up.starts_with("AUTH ") {
                wh.write_all(b"235 2.7.0 Authentication successful\r\n")
                    .await
                    .unwrap();
            } else if up.starts_with("MAIL FROM:") || up.starts_with("RCPT TO:") {
                wh.write_all(b"250 2.1.0 OK\r\n").await.unwrap();
            } else if up == "DATA" {
                in_data = true;
                wh.write_all(b"354 End data with <CR><LF>.<CR><LF>\r\n")
                    .await
                    .unwrap();
            } else if up == "QUIT" {
                wh.write_all(b"221 2.0.0 Bye\r\n").await.unwrap();
                break;
            } else {
                wh.write_all(b"250 OK\r\n").await.unwrap();
            }
        }
    });

    let imap_appended = Arc::new(Mutex::new(false));
    let imap_app_clone = imap_appended.clone();
    let imap_task = tokio::spawn(async move {
        let (mut sock, _) = imap_listener.accept().await.unwrap();
        sock.write_all(b"* OK Mock Sent IMAP\r\n").await.unwrap();
        let (rh, mut wh) = sock.into_split();
        let mut reader = BufReader::new(rh);
        let mut line = String::new();
        loop {
            line.clear();
            let n = reader.read_line(&mut line).await.unwrap();
            if n == 0 {
                break;
            }
            let trimmed = line.trim().to_string();
            let mut parts = trimmed.splitn(2, ' ');
            let tag = parts.next().unwrap_or("A0");
            let cmd = parts.next().unwrap_or("");
            let up = cmd.to_ascii_uppercase();

            if up.starts_with("APPEND ") {
                // Parse literal size `{NNN}`
                let size_str = trimmed
                    .split('{')
                    .nth(1)
                    .and_then(|s| s.split('}').next())
                    .unwrap_or("0");
                let size: usize = size_str.parse().unwrap_or(0);
                wh.write_all(b"+ Ready for literal data\r\n").await.unwrap();
                let mut buf = vec![0u8; size + 2]; // +2 for trailing \r\n
                reader.read_exact(&mut buf).await.unwrap();
                *imap_app_clone.lock().unwrap() = true;
                wh.write_all(format!("{tag} OK APPEND completed\r\n").as_bytes())
                    .await
                    .unwrap();
            } else if up.starts_with("UID SEARCH") {
                wh.write_all(b"* SEARCH\r\n").await.unwrap();
                wh.write_all(format!("{tag} OK SEARCH completed\r\n").as_bytes())
                    .await
                    .unwrap();
            } else if up.starts_with("SELECT ") {
                wh.write_all(b"* 0 EXISTS\r\n* OK [UIDVALIDITY 1] ok\r\n")
                    .await
                    .unwrap();
                wh.write_all(format!("{tag} OK SELECT completed\r\n").as_bytes())
                    .await
                    .unwrap();
            } else if up.starts_with("LOGOUT") {
                wh.write_all(format!("* BYE\r\n{tag} OK LOGOUT\r\n").as_bytes())
                    .await
                    .unwrap();
                break;
            } else {
                wh.write_all(format!("{tag} OK\r\n").as_bytes()).await.unwrap();
            }
        }
    });

    let dir = temp_test_dir("smtp-append");
    let vault: Arc<dyn VaultStore> = Arc::new(MemoryVault::new());
    let master = vault.get_or_create_master_key().unwrap();
    let db = Database::open_encrypted(&dir.join("mail.db"), &master).unwrap();

    let cred_key = vault
        .save_account_secret(
            "acc-sender-163",
            &AccountSecret {
                password: Some("SMTP_PASS".to_string()),
                access_token: None,
                refresh_token: None,
                expires_at: None,
            },
        )
        .unwrap();

    db.insert_or_update_account(&NewAccountRecord {
        id: "acc-sender-163".to_string(),
        display_name: "Demo Sender".to_string(),
        email: "demo.sender@example.com".to_string(),
        provider: "netease163".to_string(),
        auth_type: "app_password".to_string(),
        credential_key: cred_key,
        imap_host: "127.0.0.1".to_string(),
        imap_port,
        smtp_host: "127.0.0.1".to_string(),
        smtp_port,
        proxy_url: None,
        auto_append_sent: true,
        signature: "Sent via openMail".to_string(),
        color_hex: "#e11d48".to_string(),
    })
    .unwrap();
    db.ensure_default_folders("acc-sender-163").unwrap();

    db.enqueue_outbox(&SendEmailInput {
        account_id: "acc-sender-163".to_string(),
        to: vec!["target@example.com".to_string()],
        cc: vec![],
        subject: "Multi-account SMTP test".to_string(),
        body_html: "<p>Hello from 163 account</p>".to_string(),
        attachments: vec![],
        in_reply_to: None,
    })
    .unwrap();

    let router = OutboxRouter::spawn(db.clone(), vault.clone(), None);
    router.process_pending_once().await;

    let _ = smtp_task.await;
    let _ = imap_task.await;

    let smtp_body = smtp_captured.lock().unwrap().clone();
    assert!(smtp_body.contains("demo.sender@example.com"));
    assert!(smtp_body.contains("Multi-account SMTP test"));
    assert!(*imap_appended.lock().unwrap(), "auto_append_sent=1 must APPEND to Sent folder");

    let outbox = db.list_outbox().unwrap();
    assert_eq!(outbox[0].status, "sent");

    drop(db);
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn remote_image_proxy_strips_referer_cookie_and_uses_neutral_ua() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let req_headers = Arc::new(Mutex::new(String::new()));
    let hdr_clone = req_headers.clone();

    // Minimal valid 1x1 PNG
    let png_bytes: Vec<u8> = vec![
        0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44,
        0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1F,
        0x15, 0xC4, 0x89, 0x00, 0x00, 0x00, 0x0A, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9C, 0x63, 0x00,
        0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0D, 0x0A, 0x2D, 0xB4, 0x00, 0x00, 0x00, 0x00, 0x49,
        0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
    ];
    let png_clone = png_bytes.clone();

    let srv = tokio::spawn(async move {
        let (sock, _) = listener.accept().await.unwrap();
        let (rh, mut wh) = sock.into_split();
        let mut reader = BufReader::new(rh);
        let mut raw = String::new();
        loop {
            let mut l = String::new();
            let n = reader.read_line(&mut l).await.unwrap();
            if n == 0 || l == "\r\n" {
                break;
            }
            raw.push_str(&l);
        }
        *hdr_clone.lock().unwrap() = raw;
        let head = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: image/png\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            png_clone.len()
        );
        wh.write_all(head.as_bytes()).await.unwrap();
        wh.write_all(&png_clone).await.unwrap();
    });

    let url = url::Url::parse(&format!("http://127.0.0.1:{port}/img.png")).unwrap();
    let (ct, fetched) = fetch_remote_image_stripped(&url, None).await.unwrap();
    let _ = srv.await;

    assert_eq!(ct, "image/png");
    assert_eq!(fetched, png_bytes);
    let captured = req_headers.lock().unwrap().to_ascii_lowercase();
    assert!(!captured.contains("referer:"));
    assert!(!captured.contains("cookie:"));
    assert!(captured.contains("user-agent: mozilla/5.0 (windows nt 10.0"));
}

#[test]
fn accounts_reorder_persists_sort_order_across_reopen() {
    let dir = temp_test_dir("reorder");
    let db_path = dir.join("mail.db");
    let vault = MemoryVault::new();
    let master = vault.get_or_create_master_key().unwrap();

    {
        let db = Database::open_encrypted(&db_path, &master).unwrap();
        for (idx, id) in ["acc-a", "acc-b", "acc-c"].iter().enumerate() {
            db.insert_or_update_account(&NewAccountRecord {
                id: id.to_string(),
                display_name: format!("Account {idx}"),
                email: format!("{id}@example.com"),
                provider: "icloud".to_string(),
                auth_type: "app_password".to_string(),
                credential_key: format!("openmail:{id}"),
                imap_host: "imap.mail.me.com".to_string(),
                imap_port: 993,
                smtp_host: "smtp.mail.me.com".to_string(),
                smtp_port: 587,
                proxy_url: None,
                auto_append_sent: false,
                signature: "Sig".to_string(),
                color_hex: "#007aff".to_string(),
            })
            .unwrap();
        }
        db.reorder_accounts(&[
            "acc-c".to_string(),
            "acc-a".to_string(),
            "acc-b".to_string(),
        ])
        .unwrap();
    }

    let reopened = Database::open_encrypted(&db_path, &master).unwrap();
    let ids: Vec<String> = reopened
        .list_accounts()
        .unwrap()
        .into_iter()
        .map(|a| a.id)
        .collect();
    assert_eq!(ids, vec!["acc-c", "acc-a", "acc-b"]);

    drop(reopened);
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn offline_account_triggers_heartbeat_and_recovers_online_automatically() {
    // Acquire an ephemeral free port, then drop it immediately to simulate network/server unreachable
    let probe_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = probe_listener.local_addr().unwrap().port();
    drop(probe_listener);

    let dir = temp_test_dir("heartbeat");
    let bodies_dir = dir.join("bodies");
    let attachments_dir = dir.join("attachments");
    std::fs::create_dir_all(&bodies_dir).unwrap();
    std::fs::create_dir_all(&attachments_dir).unwrap();

    let vault: Arc<dyn VaultStore> = Arc::new(MemoryVault::new());
    let master = vault.get_or_create_master_key().unwrap();
    let crypto = FileCrypto::derive_from_master(&master).unwrap();
    let db = Database::open_encrypted(&dir.join("mail.db"), &master).unwrap();

    let cred_key = vault
        .save_account_secret(
            "acc-hb-test",
            &AccountSecret {
                password: Some("secret-pass".to_string()),
                access_token: None,
                refresh_token: None,
                expires_at: None,
            },
        )
        .unwrap();

    db.insert_or_update_account(&NewAccountRecord {
        id: "acc-hb-test".to_string(),
        display_name: "Heartbeat Mail".to_string(),
        email: "hb@example.com".to_string(),
        provider: "custom".to_string(),
        auth_type: "app_password".to_string(),
        credential_key: cred_key,
        imap_host: "127.0.0.1".to_string(),
        imap_port: port,
        smtp_host: "127.0.0.1".to_string(),
        smtp_port: 1025,
        proxy_url: None,
        auto_append_sent: false,
        signature: "Sig".to_string(),
        color_hex: "#007aff".to_string(),
    })
    .unwrap();
    db.ensure_default_folders("acc-hb-test").unwrap();

    let sync_mgr = SyncManager::new(
        db.clone(),
        vault.clone(),
        crypto,
        bodies_dir,
        attachments_dir,
        None,
    )
    .with_heartbeat_timings(Duration::from_millis(80), Duration::from_millis(200));

    let account = db.get_account("acc-hb-test").unwrap();
    sync_mgr.start_or_restart_worker(account);

    // Phase 1: Unreachable host must transition account to 'offline'
    let deadline = Instant::now() + Duration::from_secs(4);
    let mut went_offline = false;
    while Instant::now() < deadline {
        let cur = db.get_account("acc-hb-test").unwrap();
        if cur.sync_status == "offline" {
            went_offline = true;
            assert!(
                cur.status_detail.unwrap_or_default().contains("心跳"),
                "offline detail should explain heartbeat recovery"
            );
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert!(went_offline, "account should enter offline status when host is unreachable");

    // Phase 2: Bring IMAP server back online on the same port; heartbeat must detect & reconnect
    let listener = TcpListener::bind(("127.0.0.1", port)).await.unwrap();
    let srv = tokio::spawn(async move {
        loop {
            let Ok((sock, _)) = listener.accept().await else {
                break;
            };
            tokio::spawn(async move {
                let (read_half, mut write_half) = sock.into_split();
                let mut reader = BufReader::new(read_half);
                if write_half
                    .write_all(b"* OK [CAPABILITY IMAP4rev1 IDLE] Mock IMAP Ready\r\n")
                    .await
                    .is_err()
                {
                    return;
                }
                let mut idle_tag: Option<String> = None;
                let mut line = String::new();
                loop {
                    line.clear();
                    let Ok(n) = reader.read_line(&mut line).await else {
                        break;
                    };
                    if n == 0 {
                        break;
                    }
                    let trimmed = line.trim();
                    if let Some(tag) = idle_tag.take() {
                        if trimmed.eq_ignore_ascii_case("DONE") {
                            let _ = write_half
                                .write_all(format!("{tag} OK IDLE terminated\r\n").as_bytes())
                                .await;
                            continue;
                        }
                    }
                    let mut parts = trimmed.splitn(2, ' ');
                    let tag = parts.next().unwrap_or("*");
                    let cmd = parts.next().unwrap_or("");
                    let cmd_upper = cmd.to_ascii_uppercase();

                    if cmd_upper.starts_with("LOGIN ") {
                        let _ = write_half
                            .write_all(format!("{tag} OK LOGIN completed\r\n").as_bytes())
                            .await;
                    } else if cmd_upper.starts_with("LIST ") {
                        let _ = write_half
                            .write_all(b"* LIST (\\HasNoChildren) \"/\" \"INBOX\"\r\n")
                            .await;
                        let _ = write_half
                            .write_all(format!("{tag} OK LIST completed\r\n").as_bytes())
                            .await;
                    } else if cmd_upper.starts_with("SELECT ") {
                        let _ = write_half
                            .write_all(
                                format!(
                                    "* 0 EXISTS\r\n* OK [UIDVALIDITY 1001] valid\r\n{tag} OK [READ-WRITE] SELECT completed\r\n"
                                )
                                .as_bytes(),
                            )
                            .await;
                    } else if cmd_upper.starts_with("UID SEARCH") {
                        let _ = write_half
                            .write_all(format!("* SEARCH\r\n{tag} OK UID SEARCH completed\r\n").as_bytes())
                            .await;
                    } else if cmd_upper.starts_with("IDLE") {
                        idle_tag = Some(tag.to_string());
                        let _ = write_half.write_all(b"+ idling\r\n").await;
                    } else if cmd_upper.starts_with("LOGOUT") {
                        let _ = write_half
                            .write_all(format!("* BYE bye\r\n{tag} OK LOGOUT completed\r\n").as_bytes())
                            .await;
                        break;
                    } else {
                        let _ = write_half
                            .write_all(format!("{tag} OK\r\n").as_bytes())
                            .await;
                    }
                }
            });
        }
    });

    let recover_deadline = Instant::now() + Duration::from_secs(5);
    let mut recovered_online = false;
    while Instant::now() < recover_deadline {
        let cur = db.get_account("acc-hb-test").unwrap();
        if cur.sync_status == "online" {
            recovered_online = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert!(
        recovered_online,
        "heartbeat must automatically recover offline account to online once network returns"
    );

    sync_mgr.stop_worker("acc-hb-test");
    srv.abort();
    drop(db);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn format_imap_uid_chunks_compresses_ranges_and_splits_batches() {
    assert!(format_imap_uid_chunks(&[0, -5], 200).is_empty());
    let chunks = format_imap_uid_chunks(&[10, 1, 2, 3, 2, 5, 7, 8, 0, -1], 4);
    assert_eq!(chunks, vec!["1:3,5", "7:8,10"]);
}

#[test]
fn mark_all_read_respects_scope_and_is_idempotent() {
    let dir = temp_test_dir("mark-all-read");
    let db_path = dir.join("mail.db");
    let vault = MemoryVault::new();
    let master = vault.get_or_create_master_key().unwrap();
    let db = Database::open_encrypted(&db_path, &master).unwrap();

    for (acc_id, email) in [("acc-a", "a@example.com"), ("acc-b", "b@example.com")] {
        db.insert_or_update_account(&NewAccountRecord {
            id: acc_id.to_string(),
            display_name: acc_id.to_string(),
            email: email.to_string(),
            provider: "custom".to_string(),
            auth_type: "app_password".to_string(),
            credential_key: format!("openmail:{acc_id}"),
            imap_host: "imap.example.com".to_string(),
            imap_port: 993,
            smtp_host: "smtp.example.com".to_string(),
            smtp_port: 465,
            proxy_url: None,
            auto_append_sent: false,
            signature: String::new(),
            color_hex: "#007aff".to_string(),
        })
        .unwrap();
    }

    {
        let conn = db.lock().unwrap();
        let rows = [
            ("m-a-in-pri-1", "acc-a", "inbox", 101i64, "primary", 1i64, 0i64),
            ("m-a-in-pro-1", "acc-a", "inbox", 102, "promotions", 1, 0),
            ("m-a-in-pro-flag", "acc-a", "inbox", 103, "promotions", 1, 1),
            ("m-a-arch-pri", "acc-a", "archive", 201, "primary", 1, 0),
            ("m-b-in-pri", "acc-b", "inbox", 301, "primary", 1, 0),
        ];
        for (id, acc, role, uid, cat, unread, flagged) in rows {
            conn.execute(
                "INSERT INTO messages (id, account_id, folder_role, uid, category, sender_name, sender_email, recipients_json, subject, snippet, body_text, received_at, is_unread, is_flagged, has_attachments)
                 VALUES (?1, ?2, ?3, ?4, ?5, 'Sender', 'sender@example.com', '[]', ?1, '', '', 1700000000, ?6, ?7, 0)",
                rusqlite::params![id, acc, role, uid, cat, unread, flagged],
            )
            .unwrap();
        }
    }

    // 1. 仅标记 acc-a + inbox + primary
    let step1 = db
        .mark_all_read(&MarkAllReadInput {
            account_id: Some("acc-a".to_string()),
            folder_role: "inbox".to_string(),
            category: "primary".to_string(),
            flagged_only: false,
        })
        .unwrap();
    assert_eq!(step1, vec![("acc-a".to_string(), "inbox".to_string(), 101)]);

    // 2. 重复执行相同作用域应幂等返回空
    let step1_repeat = db
        .mark_all_read(&MarkAllReadInput {
            account_id: Some("acc-a".to_string()),
            folder_role: "inbox".to_string(),
            category: "primary".to_string(),
            flagged_only: false,
        })
        .unwrap();
    assert!(step1_repeat.is_empty());

    // 3. 仅标记星标未读邮件
    let step2 = db
        .mark_all_read(&MarkAllReadInput {
            account_id: Some("acc-a".to_string()),
            folder_role: "inbox".to_string(),
            category: "all".to_string(),
            flagged_only: true,
        })
        .unwrap();
    assert_eq!(step2, vec![("acc-a".to_string(), "inbox".to_string(), 103)]);

    // 4. 全局（account_id = None）标记 inbox + all，保留 archive 未读不受影响
    let step3 = db
        .mark_all_read(&MarkAllReadInput {
            account_id: None,
            folder_role: "inbox".to_string(),
            category: "all".to_string(),
            flagged_only: false,
        })
        .unwrap();
    assert_eq!(step3.len(), 2);

    let archive_unread: i64 = {
        let conn = db.lock().unwrap();
        conn.query_row(
            "SELECT is_unread FROM messages WHERE id = 'm-a-arch-pri'",
            [],
            |r| r.get(0),
        )
        .unwrap()
    };
    assert_eq!(archive_unread, 1);

    drop(db);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn update_account_persists_all_fields_and_prevents_email_conflicts() {
    let dir = temp_test_dir("update-account");
    let vault = MemoryVault::new();
    let master = vault.get_or_create_master_key().unwrap();
    let db = Database::open_encrypted(&dir.join("mail.db"), &master).unwrap();

    for (id, email) in [("acc-1", "one@163.com"), ("acc-2", "two@qq.com")] {
        db.insert_or_update_account(&NewAccountRecord {
            id: id.to_string(),
            display_name: id.to_string(),
            email: email.to_string(),
            provider: "netease163".to_string(),
            auth_type: "app_password".to_string(),
            credential_key: format!("openmail:{id}"),
            imap_host: "imap.163.com".to_string(),
            imap_port: 993,
            smtp_host: "smtp.163.com".to_string(),
            smtp_port: 465,
            proxy_url: Some("socks5://127.0.0.1:7890".to_string()),
            auto_append_sent: true,
            signature: "Old Sig".to_string(),
            color_hex: "#e11d48".to_string(),
        })
        .unwrap();
    }

    // Duplicate email belonging to another account must be rejected
    let conflict = db.update_account(
        &crate::models::UpdateAccountInput {
            account_id: "acc-1".to_string(),
            display_name: "Updated".to_string(),
            email: "two@qq.com".to_string(),
            provider: "qq".to_string(),
            imap_host: "imap.qq.com".to_string(),
            imap_port: 993,
            smtp_host: "smtp.qq.com".to_string(),
            smtp_port: 465,
            proxy_url: None,
            auto_append_sent: true,
            signature: "New Sig".to_string(),
            color_hex: "#10b981".to_string(),
            password: None,
        },
        None,
    );
    assert!(conflict.is_err());

    db.update_account(
        &crate::models::UpdateAccountInput {
            account_id: "acc-1".to_string(),
            display_name: "Updated Main".to_string(),
            email: "one-new@gmail.com".to_string(),
            provider: "gmail".to_string(),
            imap_host: "imap.gmail.com".to_string(),
            imap_port: 993,
            smtp_host: "smtp.gmail.com".to_string(),
            smtp_port: 587,
            proxy_url: None,
            auto_append_sent: false,
            signature: "New Gmail Sig".to_string(),
            color_hex: "#3b82f6".to_string(),
            password: None,
        },
        Some("app_password"),
    )
    .unwrap();

    let updated = db.get_account("acc-1").unwrap();
    assert_eq!(updated.display_name, "Updated Main");
    assert_eq!(updated.email, "one-new@gmail.com");
    assert_eq!(updated.provider, "gmail");
    assert_eq!(updated.imap_host, "imap.gmail.com");
    assert_eq!(updated.smtp_port, 587);
    assert_eq!(updated.proxy_url, None);
    assert!(!updated.auto_append_sent);
    assert_eq!(updated.signature, "New Gmail Sig");
    assert_eq!(updated.sync_status, "syncing");

    drop(db);
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn auxiliary_folder_error_does_not_fail_inbox_sync_and_auth_rejection_marks_auth_error() {
    let dir = temp_test_dir("aux-and-auth");
    let bodies_dir = dir.join("bodies");
    let attachments_dir = dir.join("attachments");
    std::fs::create_dir_all(&bodies_dir).unwrap();
    std::fs::create_dir_all(&attachments_dir).unwrap();

    let vault: Arc<dyn VaultStore> = Arc::new(MemoryVault::new());
    let master = vault.get_or_create_master_key().unwrap();
    let crypto = FileCrypto::derive_from_master(&master).unwrap();
    let db = Database::open_encrypted(&dir.join("mail.db"), &master).unwrap();

    // Server 1: returns NO on SELECT Drafts, OK on INBOX -> account must reach online
    let listener1 = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port1 = listener1.local_addr().unwrap().port();
    let srv1 = tokio::spawn(async move {
        loop {
            let Ok((sock, _)) = listener1.accept().await else { break };
            tokio::spawn(async move {
                let (rh, mut wh) = sock.into_split();
                let mut reader = BufReader::new(rh);
                let _ = wh.write_all(b"* OK [CAPABILITY IMAP4rev1 IDLE] Mock 163\r\n").await;
                let mut idle_tag: Option<String> = None;
                let mut line = String::new();
                loop {
                    line.clear();
                    let Ok(n) = reader.read_line(&mut line).await else { break };
                    if n == 0 { break; }
                    let trimmed = line.trim();
                    if let Some(tag) = idle_tag.take() {
                        if trimmed.eq_ignore_ascii_case("DONE") {
                            let _ = wh.write_all(format!("{tag} OK IDLE terminated\r\n").as_bytes()).await;
                            continue;
                        }
                    }
                    let mut parts = trimmed.splitn(2, ' ');
                    let tag = parts.next().unwrap_or("*");
                    let cmd = parts.next().unwrap_or("");
                    let up = cmd.to_ascii_uppercase();
                    if up.starts_with("LOGIN ") || up.starts_with("ID ") {
                        let _ = wh.write_all(format!("{tag} OK\r\n").as_bytes()).await;
                    } else if up.starts_with("LIST ") {
                        let _ = wh.write_all(b"* LIST (\\HasNoChildren) \"/\" \"INBOX\"\r\n").await;
                        let _ = wh.write_all(b"* LIST (\\Drafts) \"/\" \"Drafts\"\r\n").await;
                        let _ = wh.write_all(format!("{tag} OK LIST\r\n").as_bytes()).await;
                    } else if up.starts_with("SELECT ") && up.contains("DRAFTS") {
                        let _ = wh.write_all(format!("{tag} NO SELECT Drafts failed\r\n").as_bytes()).await;
                    } else if up.starts_with("SELECT ") {
                        let _ = wh.write_all(format!("* 0 EXISTS\r\n* OK [UIDVALIDITY 1] ok\r\n{tag} OK SELECT\r\n").as_bytes()).await;
                    } else if up.starts_with("UID SEARCH") {
                        let _ = wh.write_all(format!("* SEARCH\r\n{tag} OK SEARCH\r\n").as_bytes()).await;
                    } else if up.starts_with("IDLE") {
                        idle_tag = Some(tag.to_string());
                        let _ = wh.write_all(b"+ idling\r\n").await;
                    } else {
                        let _ = wh.write_all(format!("{tag} OK\r\n").as_bytes()).await;
                    }
                }
            });
        }
    });

    // Server 2: rejects LOGIN with Unsafe Login -> account must enter auth_error, NOT offline
    let listener2 = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port2 = listener2.local_addr().unwrap().port();
    let srv2 = tokio::spawn(async move {
        loop {
            let Ok((sock, _)) = listener2.accept().await else { break };
            tokio::spawn(async move {
                let (rh, mut wh) = sock.into_split();
                let mut reader = BufReader::new(rh);
                let _ = wh.write_all(b"* OK Mock 163 Reject\r\n").await;
                let mut line = String::new();
                while let Ok(n) = reader.read_line(&mut line).await {
                    if n == 0 { break; }
                    let trimmed = line.trim();
                    let tag = trimmed.split_whitespace().next().unwrap_or("*");
                    if trimmed.to_ascii_uppercase().contains("LOGIN ") {
                        let _ = wh.write_all(format!("{tag} NO Unsafe Login\r\n").as_bytes()).await;
                    } else {
                        let _ = wh.write_all(format!("{tag} OK\r\n").as_bytes()).await;
                    }
                    line.clear();
                }
            });
        }
    });

    for (id, port) in [("acc-aux", port1), ("acc-reject", port2)] {
        let cred = vault
            .save_account_secret(
                id,
                &AccountSecret {
                    password: Some("pass".to_string()),
                    access_token: None,
                    refresh_token: None,
                    expires_at: None,
                },
            )
            .unwrap();
        db.insert_or_update_account(&NewAccountRecord {
            id: id.to_string(),
            display_name: id.to_string(),
            email: format!("{id}@163.com"),
            provider: "netease163".to_string(),
            auth_type: "app_password".to_string(),
            credential_key: cred,
            imap_host: "127.0.0.1".to_string(),
            imap_port: port,
            smtp_host: "127.0.0.1".to_string(),
            smtp_port: 1025,
            proxy_url: None,
            auto_append_sent: true,
            signature: String::new(),
            color_hex: "#e11d48".to_string(),
        })
        .unwrap();
    }

    let sync_mgr = SyncManager::new(
        db.clone(),
        vault.clone(),
        crypto,
        bodies_dir,
        attachments_dir,
        None,
    )
    .with_heartbeat_timings(Duration::from_millis(80), Duration::from_millis(200));

    sync_mgr.start_or_restart_worker(db.get_account("acc-aux").unwrap());
    sync_mgr.start_or_restart_worker(db.get_account("acc-reject").unwrap());

    let deadline = Instant::now() + Duration::from_secs(4);
    let mut aux_online = false;
    let mut reject_auth_err = false;
    while Instant::now() < deadline {
        if db.get_account("acc-aux").unwrap().sync_status == "online" {
            aux_online = true;
        }
        let rej = db.get_account("acc-reject").unwrap();
        if rej.sync_status == "auth_error" {
            reject_auth_err = rej
                .status_detail
                .unwrap_or_default()
                .contains("Unsafe Login");
        }
        if aux_online && reject_auth_err {
            break;
        }
        tokio::time::sleep(Duration::from_millis(30)).await;
    }

    assert!(aux_online, "auxiliary folder failure must not stop account from going online");
    assert!(reject_auth_err, "Unsafe Login must classify as auth_error with clear diagnosis");

    sync_mgr.stop_worker("acc-aux");
    sync_mgr.stop_worker("acc-reject");
    srv1.abort();
    srv2.abort();
    drop(db);
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn imap_without_idle_support_falls_back_to_noop_polling_and_stays_online() {
    let dir = temp_test_dir("no-idle-fallback");
    let db_path = dir.join("mail.db");
    let bodies_dir = dir.join("bodies");
    let attachments_dir = dir.join("attachments");
    std::fs::create_dir_all(&bodies_dir).unwrap();
    std::fs::create_dir_all(&attachments_dir).unwrap();

    let vault = Arc::new(MemoryVault::new());
    let master = vault.get_or_create_master_key().unwrap();
    let crypto = FileCrypto::derive_from_master(&master).unwrap();
    let db = Database::open_encrypted(&db_path, &master).unwrap();

    // Server 1: CAPABILITY explicitly omits IDLE (like 126/163 IMAP) -> must never send IDLE
    let s1_idle_called = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let s1_idle_flag = s1_idle_called.clone();
    let listener1 = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port1 = listener1.local_addr().unwrap().port();
    let srv1 = tokio::spawn(async move {
        loop {
            let Ok((sock, _)) = listener1.accept().await else { break };
            let flag = s1_idle_flag.clone();
            tokio::spawn(async move {
                let (rh, mut wh) = sock.into_split();
                let mut reader = BufReader::new(rh);
                let _ = wh.write_all(b"* OK Mock 126 Ready\r\n").await;
                let mut line = String::new();
                while let Ok(n) = reader.read_line(&mut line).await {
                    if n == 0 {
                        break;
                    }
                    let trimmed = line.trim().to_string();
                    line.clear();
                    let mut parts = trimmed.splitn(2, ' ');
                    let tag = parts.next().unwrap_or("*");
                    let cmd = parts.next().unwrap_or("");
                    let up = cmd.to_ascii_uppercase();
                    if up.starts_with("CAPABILITY") {
                        let _ = wh
                            .write_all(
                                format!("* CAPABILITY IMAP4rev1 AUTH=PLAIN ID\r\n{tag} OK CAPABILITY completed\r\n")
                                    .as_bytes(),
                            )
                            .await;
                    } else if up.starts_with("LIST ") {
                        let _ = wh
                            .write_all(b"* LIST (\\HasNoChildren) \"/\" \"INBOX\"\r\n")
                            .await;
                        let _ = wh.write_all(format!("{tag} OK LIST\r\n").as_bytes()).await;
                    } else if up.starts_with("SELECT ") {
                        let _ = wh
                            .write_all(
                                format!("* 0 EXISTS\r\n* OK [UIDVALIDITY 1] ok\r\n{tag} OK SELECT\r\n")
                                    .as_bytes(),
                            )
                            .await;
                    } else if up.starts_with("UID SEARCH") {
                        let _ = wh
                            .write_all(format!("* SEARCH\r\n{tag} OK SEARCH\r\n").as_bytes())
                            .await;
                    } else if up.starts_with("IDLE") {
                        flag.store(true, std::sync::atomic::Ordering::SeqCst);
                        let _ = wh
                            .write_all(format!("{tag} BAD command not support\r\n").as_bytes())
                            .await;
                    } else {
                        let _ = wh.write_all(format!("{tag} OK\r\n").as_bytes()).await;
                    }
                }
            });
        }
    });

    // Server 2: CAPABILITY empty, rejects IDLE with `BAD command not support` -> runtime downgrade
    let listener2 = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port2 = listener2.local_addr().unwrap().port();
    let srv2 = tokio::spawn(async move {
        loop {
            let Ok((sock, _)) = listener2.accept().await else { break };
            tokio::spawn(async move {
                let (rh, mut wh) = sock.into_split();
                let mut reader = BufReader::new(rh);
                let _ = wh.write_all(b"* OK Mock No-Idle Ready\r\n").await;
                let mut line = String::new();
                while let Ok(n) = reader.read_line(&mut line).await {
                    if n == 0 {
                        break;
                    }
                    let trimmed = line.trim().to_string();
                    line.clear();
                    let mut parts = trimmed.splitn(2, ' ');
                    let tag = parts.next().unwrap_or("*");
                    let cmd = parts.next().unwrap_or("");
                    let up = cmd.to_ascii_uppercase();
                    if up.starts_with("LIST ") {
                        let _ = wh
                            .write_all(b"* LIST (\\HasNoChildren) \"/\" \"INBOX\"\r\n")
                            .await;
                        let _ = wh.write_all(format!("{tag} OK LIST\r\n").as_bytes()).await;
                    } else if up.starts_with("SELECT ") {
                        let _ = wh
                            .write_all(
                                format!("* 0 EXISTS\r\n* OK [UIDVALIDITY 2] ok\r\n{tag} OK SELECT\r\n")
                                    .as_bytes(),
                            )
                            .await;
                    } else if up.starts_with("UID SEARCH") {
                        let _ = wh
                            .write_all(format!("* SEARCH\r\n{tag} OK SEARCH\r\n").as_bytes())
                            .await;
                    } else if up.starts_with("IDLE") {
                        let _ = wh
                            .write_all(format!("{tag} BAD command not support\r\n").as_bytes())
                            .await;
                    } else {
                        let _ = wh.write_all(format!("{tag} OK\r\n").as_bytes()).await;
                    }
                }
            });
        }
    });

    for (id, port) in [("acc-cap-noidle", port1), ("acc-bad-idle", port2)] {
        let cred = vault
            .save_account_secret(
                id,
                &AccountSecret {
                    password: Some("pass".to_string()),
                    access_token: None,
                    refresh_token: None,
                    expires_at: None,
                },
            )
            .unwrap();
        db.insert_or_update_account(&NewAccountRecord {
            id: id.to_string(),
            display_name: id.to_string(),
            email: format!("{id}@126.com"),
            provider: "netease163".to_string(),
            auth_type: "app_password".to_string(),
            credential_key: cred,
            imap_host: "127.0.0.1".to_string(),
            imap_port: port,
            smtp_host: "127.0.0.1".to_string(),
            smtp_port: 1025,
            proxy_url: None,
            auto_append_sent: true,
            signature: String::new(),
            color_hex: "#6366f1".to_string(),
        })
        .unwrap();
    }

    let sync_mgr = SyncManager::new(
        db.clone(),
        vault.clone(),
        crypto,
        bodies_dir,
        attachments_dir,
        None,
    )
    .with_heartbeat_timings(Duration::from_millis(80), Duration::from_millis(200));

    sync_mgr.start_or_restart_worker(db.get_account("acc-cap-noidle").unwrap());
    sync_mgr.start_or_restart_worker(db.get_account("acc-bad-idle").unwrap());

    let deadline = Instant::now() + Duration::from_secs(5);
    let mut cap_polling_online = false;
    let mut bad_polling_online = false;
    while Instant::now() < deadline {
        let a1 = db.get_account("acc-cap-noidle").unwrap();
        if a1.sync_status == "online"
            && a1.status_detail.as_deref().unwrap_or("").contains("轮询")
        {
            cap_polling_online = true;
        }
        let a2 = db.get_account("acc-bad-idle").unwrap();
        if a2.sync_status == "online"
            && a2.status_detail.as_deref().unwrap_or("").contains("轮询")
        {
            bad_polling_online = true;
        }
        if cap_polling_online && bad_polling_online {
            break;
        }
        tokio::time::sleep(Duration::from_millis(30)).await;
    }

    assert!(
        cap_polling_online,
        "CAPABILITY without IDLE must switch directly to NOOP polling and stay online"
    );
    assert!(
        !s1_idle_called.load(std::sync::atomic::Ordering::SeqCst),
        "IDLE must not be sent when CAPABILITY explicitly omits IDLE"
    );
    assert!(
        bad_polling_online,
        "BAD command not support on IDLE must downgrade cleanly to NOOP polling and stay online"
    );

    sync_mgr.stop_worker("acc-cap-noidle");
    sync_mgr.stop_worker("acc-bad-idle");
    srv1.abort();
    srv2.abort();
    drop(db);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn bulk_delete_messages_handles_trash_uid_conflict_and_permanent_cleanup() {
    let dir = temp_test_dir("bulk-delete");
    let db_path = dir.join("mail.db");
    let vault = MemoryVault::new();
    let master = vault.get_or_create_master_key().unwrap();
    let crypto = FileCrypto::derive_from_master(&master).unwrap();
    let db = Database::open_encrypted(&db_path, &master).unwrap();

    db.insert_or_update_account(&NewAccountRecord {
        id: "acc-del".to_string(),
        display_name: "Del Test".to_string(),
        email: "del@example.com".to_string(),
        provider: "custom".to_string(),
        auth_type: "app_password".to_string(),
        credential_key: "openmail:acc-del".to_string(),
        imap_host: "imap.example.com".to_string(),
        imap_port: 993,
        smtp_host: "smtp.example.com".to_string(),
        smtp_port: 465,
        proxy_url: None,
        auto_append_sent: false,
        signature: String::new(),
        color_hex: "#007aff".to_string(),
    })
    .unwrap();

    let body_file = dir.join("m1.enc");
    crypto.write_encrypted_file(&body_file, b"<p>Secret</p>").unwrap();
    let body_path_str = body_file.to_string_lossy().to_string();

    {
        let conn = db.lock().unwrap();
        // m-inbox-conflict 与 m-trash-existing 故意共用 uid=101，验证移至废纸篓时不触发 UNIQUE 冲突
        conn.execute(
            "INSERT INTO messages (id, account_id, folder_role, uid, category, sender_name, sender_email, recipients_json, subject, snippet, body_text, body_html_path, received_at, is_unread, is_flagged, has_attachments)
             VALUES ('m-inbox-conflict', 'acc-del', 'inbox', 101, 'primary', 'A', 'a@example.com', '[]', 'Subj1', '', 'Body1', ?1, 1700000001, 1, 0, 1)",
            rusqlite::params![body_path_str],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO messages (id, account_id, folder_role, uid, category, sender_name, sender_email, recipients_json, subject, snippet, body_text, received_at, is_unread, is_flagged, has_attachments)
             VALUES ('m-inbox-2', 'acc-del', 'inbox', 102, 'primary', 'B', 'b@example.com', '[]', 'Subj2', '', 'Body2', 1700000002, 0, 0, 0)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO messages (id, account_id, folder_role, uid, category, sender_name, sender_email, recipients_json, subject, snippet, body_text, received_at, is_unread, is_flagged, has_attachments)
             VALUES ('m-trash-existing', 'acc-del', 'trash', 101, 'primary', 'C', 'c@example.com', '[]', 'OldTrash', '', '', 1700000000, 0, 0, 0)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO messages_fts_cjk(message_id, tokens) VALUES ('m-inbox-conflict', 'subj1 body1')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO attachments (id, message_id, account_id, part_id, filename, mime_type, size_bytes, is_inline)
             VALUES ('att-1', 'm-inbox-conflict', 'acc-del', '0', 'doc.pdf', 'application/pdf', 123, 0)",
            [],
        )
        .unwrap();
    }

    // 1. 批量移至废纸篓（含已在 trash 的 ID 与重复 ID）
    let moved = db
        .bulk_delete_messages(&BulkDeleteMessagesInput {
            ids: vec![
                "m-inbox-conflict".to_string(),
                "m-inbox-2".to_string(),
                "m-inbox-2".to_string(),
                "m-trash-existing".to_string(),
                "missing-id".to_string(),
            ],
            permanent: false,
        })
        .unwrap();
    assert_eq!(moved.len(), 2);

    // 重复移至废纸篓应幂等返回空
    let moved_again = db
        .bulk_delete_messages(&BulkDeleteMessagesInput {
            ids: vec!["m-inbox-conflict".to_string(), "m-inbox-2".to_string()],
            permanent: false,
        })
        .unwrap();
    assert!(moved_again.is_empty());

    // 2. 批量彻底删除
    let purged = db
        .bulk_delete_messages(&BulkDeleteMessagesInput {
            ids: vec![
                "m-inbox-conflict".to_string(),
                "m-inbox-2".to_string(),
                "m-trash-existing".to_string(),
            ],
            permanent: true,
        })
        .unwrap();
    assert_eq!(purged.len(), 3);
    assert!(!body_file.exists(), "encrypted body cache file must be removed");

    {
        let conn = db.lock().unwrap();
        let msg_cnt: i64 = conn
            .query_row("SELECT COUNT(*) FROM messages WHERE account_id = 'acc-del'", [], |r| r.get(0))
            .unwrap();
        let fts_cnt: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM messages_fts_cjk WHERE message_id = 'm-inbox-conflict'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        let att_cnt: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM attachments WHERE message_id = 'm-inbox-conflict'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(msg_cnt, 0);
        assert_eq!(fts_cnt, 0);
        assert_eq!(att_cnt, 0);
    }

    drop(db);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn empty_trash_respects_account_scope_cleans_caches_and_preserves_other_folders() {
    let dir = temp_test_dir("empty-trash");
    let db_path = dir.join("mail.db");
    let vault = MemoryVault::new();
    let master = vault.get_or_create_master_key().unwrap();
    let crypto = FileCrypto::derive_from_master(&master).unwrap();
    let db = Database::open_encrypted(&db_path, &master).unwrap();

    for (acc_id, email) in [("acc-1", "a1@example.com"), ("acc-2", "a2@example.com")] {
        db.insert_or_update_account(&NewAccountRecord {
            id: acc_id.to_string(),
            display_name: acc_id.to_string(),
            email: email.to_string(),
            provider: "custom".to_string(),
            auth_type: "app_password".to_string(),
            credential_key: format!("openmail:{acc_id}"),
            imap_host: "imap.example.com".to_string(),
            imap_port: 993,
            smtp_host: "smtp.example.com".to_string(),
            smtp_port: 465,
            proxy_url: None,
            auto_append_sent: false,
            signature: String::new(),
            color_hex: "#007aff".to_string(),
        })
        .unwrap();
    }

    let trash1_file = dir.join("trash1.enc");
    crypto.write_encrypted_file(&trash1_file, b"<p>Trash1</p>").unwrap();
    let trash1_path = trash1_file.to_string_lossy().to_string();

    {
        let conn = db.lock().unwrap();
        conn.execute(
            "INSERT INTO messages (id, account_id, folder_role, uid, category, sender_name, sender_email, recipients_json, subject, snippet, body_text, body_html_path, received_at, is_unread, is_flagged, has_attachments)
             VALUES ('m-t1', 'acc-1', 'trash', 101, 'primary', 'S1', 's1@example.com', '[]', 'Trash1', '', 'Trash1Body', ?1, 1700000001, 0, 0, 1)",
            rusqlite::params![trash1_path],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO messages (id, account_id, folder_role, uid, category, sender_name, sender_email, recipients_json, subject, snippet, body_text, received_at, is_unread, is_flagged, has_attachments)
             VALUES ('m-i1', 'acc-1', 'inbox', 102, 'primary', 'S1', 's1@example.com', '[]', 'Inbox1', '', '', 1700000002, 1, 0, 0)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO messages (id, account_id, folder_role, uid, category, sender_name, sender_email, recipients_json, subject, snippet, body_text, received_at, is_unread, is_flagged, has_attachments)
             VALUES ('m-t2', 'acc-2', 'trash', 201, 'primary', 'S2', 's2@example.com', '[]', 'Trash2', '', '', 1700000003, 0, 0, 0)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO messages (id, account_id, folder_role, uid, category, sender_name, sender_email, recipients_json, subject, snippet, body_text, received_at, is_unread, is_flagged, has_attachments)
             VALUES ('m-i2', 'acc-2', 'inbox', 202, 'primary', 'S2', 's2@example.com', '[]', 'Inbox2', '', '', 1700000004, 1, 0, 0)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO messages_fts_cjk(message_id, tokens) VALUES ('m-t1', 'trash1')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO attachments (id, message_id, account_id, part_id, filename, mime_type, size_bytes, is_inline)
             VALUES ('att-t1', 'm-t1', 'acc-1', '0', 't.txt', 'text/plain', 10, 0)",
            [],
        )
        .unwrap();
    }

    // 1. 仅清空 acc-1 废纸篓
    let cleared1 = db.empty_trash(Some("acc-1")).unwrap();
    assert_eq!(cleared1, vec![("acc-1".to_string(), "trash".to_string(), 101)]);
    assert!(!trash1_file.exists(), "acc-1 trash body cache file must be removed");
    assert!(db.empty_trash(Some("acc-1")).unwrap().is_empty());

    // 2. 清空全部账号废纸篓（应只剩 acc-2 的废纸篓，且两个账号 inbox 均完好）
    let cleared_all = db.empty_trash(None).unwrap();
    assert_eq!(cleared_all, vec![("acc-2".to_string(), "trash".to_string(), 201)]);

    {
        let conn = db.lock().unwrap();
        let remaining_trash: i64 = conn
            .query_row("SELECT COUNT(*) FROM messages WHERE folder_role = 'trash'", [], |r| r.get(0))
            .unwrap();
        let remaining_inbox: i64 = conn
            .query_row("SELECT COUNT(*) FROM messages WHERE folder_role = 'inbox'", [], |r| r.get(0))
            .unwrap();
        let fts_cnt: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM messages_fts_cjk WHERE message_id = 'm-t1'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        let att_cnt: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM attachments WHERE message_id = 'm-t1'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(remaining_trash, 0);
        assert_eq!(remaining_inbox, 2);
        assert_eq!(fts_cnt, 0);
        assert_eq!(att_cnt, 0);
    }

    drop(db);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn upsert_message_avoids_pk_collision_after_message_moved_to_trash() {
    let dir = temp_test_dir("pk-collision");
    let db_path = dir.join("mail.db");
    let vault = MemoryVault::new();
    let master = vault.get_or_create_master_key().unwrap();
    let db = Database::open_encrypted(&db_path, &master).unwrap();

    db.insert_or_update_account(&NewAccountRecord {
        id: "acc-pk".to_string(),
        display_name: "PK Test".to_string(),
        email: "pk@gmail.com".to_string(),
        provider: "gmail".to_string(),
        auth_type: "oauth2".to_string(),
        credential_key: "openmail:acc-pk".to_string(),
        imap_host: "imap.gmail.com".to_string(),
        imap_port: 993,
        smtp_host: "smtp.gmail.com".to_string(),
        smtp_port: 587,
        proxy_url: None,
        auto_append_sent: false,
        signature: String::new(),
        color_hex: "#4285f4".to_string(),
    })
    .unwrap();

    let make_msg = || NewMessageRecord {
        id: "acc-pk:inbox:101".to_string(),
        account_id: "acc-pk".to_string(),
        folder_role: "inbox".to_string(),
        uid: 101,
        message_id: Some("<pk-101@gmail.com>".to_string()),
        thread_id: None,
        category: "primary".to_string(),
        sender_name: Some("Sender".to_string()),
        sender_email: "sender@example.com".to_string(),
        recipients: vec![],
        subject: "Subject 101".to_string(),
        snippet: "Snippet".to_string(),
        body_text: "Body".to_string(),
        body_html_path: None,
        received_at: 1700000101,
        is_unread: true,
        is_flagged: false,
        attachments: vec![NewAttachmentRecord {
            id: "acc-pk:inbox:101:att:0".to_string(),
            part_id: "0".to_string(),
            filename: "file.txt".to_string(),
            mime_type: "text/plain".to_string(),
            size_bytes: 5,
            content_id: None,
            is_inline: false,
            local_cache_path: None,
        }],
    };

    assert!(db.upsert_message(&make_msg()).unwrap());

    // 移至废纸篓后，该记录 folder_role 变为 trash，但 id 仍保留 acc-pk:inbox:101
    let moved = db
        .bulk_delete_messages(&BulkDeleteMessagesInput {
            ids: vec!["acc-pk:inbox:101".to_string()],
            permanent: false,
        })
        .unwrap();
    assert_eq!(moved.len(), 1);

    // 后台同步再次拉到相同 (acc-pk, inbox, 101) 时不得触发 messages.id 或 attachments.id 唯一键冲突
    assert!(db.upsert_message(&make_msg()).unwrap());
    // 再次同步同一 (acc-pk, inbox, 101) 应命中 existing_id 更新且返回 false
    assert!(!db.upsert_message(&make_msg()).unwrap());

    {
        let conn = db.lock().unwrap();
        let inbox_cnt: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM messages WHERE account_id = 'acc-pk' AND folder_role = 'inbox'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        let trash_cnt: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM messages WHERE account_id = 'acc-pk' AND folder_role = 'trash'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        let att_cnt: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM attachments WHERE account_id = 'acc-pk'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(inbox_cnt, 1);
        assert_eq!(trash_cnt, 1);
        assert_eq!(att_cnt, 2);
    }

    drop(db);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn gmail_app_password_and_proxy_spec_normalization_handles_spaces_and_bare_ports() {
    assert_eq!(
        normalize_app_password("gmail", "imap.gmail.com", "  abcd efgh ijkl mnop  "),
        "abcdefghijklmnop"
    );
    assert_eq!(
        normalize_app_password("custom", "imap.gmail.com", "ab cd ef gh ij kl mn op"),
        "abcdefghijklmnop"
    );
    assert_eq!(
        normalize_app_password("netease163", "imap.163.com", "  AUTH1234  "),
        "AUTH1234"
    );

    assert_eq!(
        parse_proxy_spec_to_url("127.0.0.1:7897").as_deref(),
        Some("http://127.0.0.1:7897")
    );
    assert_eq!(
        parse_proxy_spec_to_url("socks5://127.0.0.1:7897").as_deref(),
        Some("socks5://127.0.0.1:7897")
    );
    assert_eq!(
        parse_proxy_spec_to_url("http=127.0.0.1:7897;https=127.0.0.1:7897;socks=127.0.0.1:7898")
            .as_deref(),
        Some("socks5://127.0.0.1:7898")
    );
    assert_eq!(
        parse_proxy_spec_to_url("http=127.0.0.1:7897;https=127.0.0.1:7897").as_deref(),
        Some("http://127.0.0.1:7897")
    );
    assert_eq!(parse_proxy_spec_to_url("   "), None);
}

#[test]
fn upsert_folder_replaces_default_placeholder_and_deduplicates_list_folders() {
    let dir = temp_test_dir("folder-dedup");
    let db_path = dir.join("mail.db");
    let vault = MemoryVault::new();
    let master = vault.get_or_create_master_key().unwrap();
    let db = Database::open_encrypted(&db_path, &master).unwrap();

    db.ensure_default_folders("acc-163-dup").unwrap();
    db.upsert_folder("acc-163-dup", "已发送", "sent", Some(1)).unwrap();
    db.upsert_folder("acc-163-dup", "草稿箱", "drafts", Some(1)).unwrap();
    db.upsert_folder("acc-163-dup", "已删除", "trash", Some(1)).unwrap();

    let folders = db.list_folders(Some("acc-163-dup")).unwrap();
    assert_eq!(folders.len(), 6);
    assert_eq!(folders.iter().filter(|f| f.role == "sent").count(), 1);
    assert_eq!(folders.iter().filter(|f| f.role == "drafts").count(), 1);
    assert_eq!(folders.iter().filter(|f| f.role == "trash").count(), 1);
    assert_eq!(
        db.get_folder_remote_name("acc-163-dup", "sent").unwrap().as_deref(),
        Some("已发送")
    );
    assert_eq!(
        db.get_folder_remote_name("acc-163-dup", "drafts").unwrap().as_deref(),
        Some("草稿箱")
    );
    assert_eq!(
        db.get_folder_remote_name("acc-163-dup", "trash").unwrap().as_deref(),
        Some("已删除")
    );

    drop(db);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn account_appearance_update_and_color_update_preserve_online_status() {
    let dir = temp_test_dir("color-no-reconnect");
    let db_path = dir.join("mail.db");
    let vault = MemoryVault::new();
    let master = vault.get_or_create_master_key().unwrap();
    let db = Database::open_encrypted(&db_path, &master).unwrap();

    db.insert_or_update_account(&NewAccountRecord {
        id: "acc-ui-1".to_string(),
        display_name: "163 Main".to_string(),
        email: "main@163.com".to_string(),
        provider: "netease163".to_string(),
        auth_type: "app_password".to_string(),
        credential_key: "openmail:acc-ui-1".to_string(),
        imap_host: "imap.163.com".to_string(),
        imap_port: 993,
        smtp_host: "smtp.163.com".to_string(),
        smtp_port: 465,
        proxy_url: None,
        auto_append_sent: true,
        signature: "Old Sig".to_string(),
        color_hex: "#007aff".to_string(),
    })
    .unwrap();
    db.update_account_sync_status("acc-ui-1", "online", Some("IMAP NOOP 已保活 · 直连"), Some(1700000000))
        .unwrap();

    db.update_account_color("acc-ui-1", "#12ab34").unwrap();
    let after_color = db.get_account("acc-ui-1").unwrap();
    assert_eq!(after_color.color_hex, "#12ab34");
    assert_eq!(after_color.sync_status, "online");
    assert_eq!(
        after_color.status_detail.as_deref(),
        Some("IMAP NOOP 已保活 · 直连")
    );

    db.update_account_with_reconnect(
        &crate::models::UpdateAccountInput {
            account_id: "acc-ui-1".to_string(),
            display_name: "163 Renamed".to_string(),
            email: "main@163.com".to_string(),
            provider: "netease163".to_string(),
            imap_host: "imap.163.com".to_string(),
            imap_port: 993,
            smtp_host: "smtp.163.com".to_string(),
            smtp_port: 465,
            proxy_url: None,
            auto_append_sent: true,
            signature: "New Sig".to_string(),
            color_hex: "#ff5588".to_string(),
            password: None,
        },
        None,
        false,
    )
    .unwrap();
    let after_appearance = db.get_account("acc-ui-1").unwrap();
    assert_eq!(after_appearance.display_name, "163 Renamed");
    assert_eq!(after_appearance.signature, "New Sig");
    assert_eq!(after_appearance.color_hex, "#ff5588");
    assert_eq!(after_appearance.sync_status, "online");
    assert_eq!(
        after_appearance.status_detail.as_deref(),
        Some("IMAP NOOP 已保活 · 直连")
    );

    drop(db);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn vault_pin_protects_and_reveals_stored_account_password() {
    use crate::security::vault_lock::{VaultLockGuard, VaultPinRecord};

    let vault = MemoryVault::new();
    assert!(vault.load_vault_pin().unwrap().is_none());

    // Store a 16-char Gmail App Password
    vault
        .save_account_secret(
            "acc-gmail-pin",
            &AccountSecret {
                password: Some("abcd1234efgh5678".to_string()),
                access_token: None,
                refresh_token: None,
                expires_at: None,
            },
        )
        .unwrap();

    // Save PBKDF2-HMAC-SHA256 PIN record (never stores plaintext PIN)
    let record = VaultPinRecord::from_pin("846291").unwrap();
    vault.save_vault_pin(&record).unwrap();
    let loaded = vault.load_vault_pin().unwrap().unwrap();
    assert_ne!(loaded.hash_hex, "846291");
    assert!(!loaded.salt_hex.is_empty());

    // Wrong PIN fails and triggers lockout after 5 attempts
    let mut guard = VaultLockGuard::new();
    for _ in 0..5 {
        assert!(guard.check_allowed().is_ok());
        assert!(!loaded.verify("000000"));
        let _ = guard.record_failure();
    }
    assert!(guard.check_allowed().is_err());

    // Reset guard and verify legitimate reveal + deletion
    guard.record_success();
    assert!(guard.check_allowed().is_ok());
    assert!(loaded.verify("846291"));
    let secret = vault.load_account_secret("acc-gmail-pin").unwrap();
    assert_eq!(secret.password.as_deref(), Some("abcd1234efgh5678"));

    vault.delete_vault_pin().unwrap();
    assert!(vault.load_vault_pin().unwrap().is_none());
}

#[test]
fn app_settings_persists_auto_load_remote_images_and_defaults_legacy_json() {
    use crate::models::AppSettings;

    // Legacy JSON without autoLoadRemoteImages must default to false
    let legacy: AppSettings = serde_json::from_str(
        r#"{"theme":"light","sidebarWidth":268,"listWidth":376}"#,
    )
    .unwrap();
    assert!(!legacy.auto_load_remote_images);
    assert_eq!(legacy.default_send_account_id, None);

    let dir = temp_test_dir("settings-remote-img");
    let db_path = dir.join("mail.db");
    let vault = MemoryVault::new();
    let master = vault.get_or_create_master_key().unwrap();
    let db = Database::open_encrypted(&db_path, &master).unwrap();

    let initial = db.load_app_settings().unwrap();
    assert!(!initial.auto_load_remote_images);
    assert_eq!(initial.default_send_account_id, None);

    let mut next = AppSettings::default();
    next.auto_load_remote_images = true;
    next.default_send_account_id = Some("acc-163".to_string());
    db.save_app_settings(&next).unwrap();

    let reloaded = db.load_app_settings().unwrap();
    assert!(reloaded.auto_load_remote_images);
    assert_eq!(reloaded.default_send_account_id.as_deref(), Some("acc-163"));

    drop(db);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn account_migration_export_preview_and_import_handles_credentials_and_conflicts() {
    use crate::account_migration::{
        export_accounts_migration, import_accounts_migration, preview_accounts_migration,
    };
    use crate::models::AccountMigrationImportInput;
    use crate::security::vault::GmailOAuthClientSecret;

    let dir_src = temp_test_dir("migration-src");
    let src_vault: Arc<dyn VaultStore> = Arc::new(MemoryVault::new());
    let src_master = src_vault.get_or_create_master_key().unwrap();
    let src_db = Database::open_encrypted(&dir_src.join("mail.db"), &src_master).unwrap();

    src_db
        .insert_or_update_account(&NewAccountRecord {
            id: "acc-src-163".to_string(),
            display_name: "网易工作".to_string(),
            email: "work@163.com".to_string(),
            provider: "netease163".to_string(),
            auth_type: "app_password".to_string(),
            credential_key: "openmail:acc-src-163".to_string(),
            imap_host: "imap.163.com".to_string(),
            imap_port: 993,
            smtp_host: "smtp.163.com".to_string(),
            smtp_port: 465,
            proxy_url: Some("system".to_string()),
            auto_append_sent: true,
            signature: "Sent from work".to_string(),
            color_hex: "#e11d48".to_string(),
        })
        .unwrap();
    src_vault
        .save_account_secret(
            "acc-src-163",
            &AccountSecret {
                password: Some("APP_PASS_163".to_string()),
                access_token: None,
                refresh_token: None,
                expires_at: None,
            },
        )
        .unwrap();

    src_db
        .insert_or_update_account(&NewAccountRecord {
            id: "acc-src-gmail".to_string(),
            display_name: "Gmail OAuth".to_string(),
            email: "alice@gmail.com".to_string(),
            provider: "gmail".to_string(),
            auth_type: "oauth2".to_string(),
            credential_key: "openmail:acc-src-gmail".to_string(),
            imap_host: "imap.gmail.com".to_string(),
            imap_port: 993,
            smtp_host: "smtp.gmail.com".to_string(),
            smtp_port: 465,
            proxy_url: Some("http://127.0.0.1:7897".to_string()),
            auto_append_sent: false,
            signature: "Best, Alice".to_string(),
            color_hex: "#007aff".to_string(),
        })
        .unwrap();
    src_vault
        .save_account_secret(
            "acc-src-gmail",
            &AccountSecret {
                password: None,
                access_token: Some("ya29.access".to_string()),
                refresh_token: Some("1//refresh".to_string()),
                expires_at: Some(1_800_000_000),
            },
        )
        .unwrap();
    src_vault
        .save_gmail_oauth_client(&GmailOAuthClientSecret {
            client_id: "demo-client.apps.googleusercontent.com".to_string(),
            client_secret: Some("demo-secret".to_string()),
        })
        .unwrap();

    let mut src_settings = src_db.load_app_settings().unwrap();
    src_settings.default_send_account_id = Some("acc-src-163".to_string());
    src_db.save_app_settings(&src_settings).unwrap();

    // 1. Export both accounts into encrypted envelope
    let exported = export_accounts_migration(
        &src_db,
        &src_vault,
        &["acc-src-163".to_string(), "acc-src-gmail".to_string()],
        "migrate-pass-2026",
    )
    .unwrap();
    assert_eq!(exported.accounts_count, 2);
    assert!(exported.includes_gmail_oauth_client);
    assert!(exported.missing_secret_emails.is_empty());
    assert!(!exported.content.contains("APP_PASS_163"));
    assert!(!exported.content.contains("1//refresh"));

    // 2. Wrong passphrase fails preview & import
    assert!(preview_accounts_migration(&src_db, &exported.content, "wrong-pass").is_err());

    // 3. Preview & import into fresh target database
    let dir_dst = temp_test_dir("migration-dst");
    let dst_vault: Arc<dyn VaultStore> = Arc::new(MemoryVault::new());
    let dst_master = dst_vault.get_or_create_master_key().unwrap();
    let dst_db = Database::open_encrypted(&dir_dst.join("mail.db"), &dst_master).unwrap();

    let preview =
        preview_accounts_migration(&dst_db, &exported.content, "migrate-pass-2026").unwrap();
    assert_eq!(preview.accounts.len(), 2);
    assert!(preview.has_gmail_oauth_client);
    assert_eq!(
        preview.default_send_account_email.as_deref(),
        Some("work@163.com")
    );
    assert!(preview.accounts.iter().all(|a| a.has_secret && !a.already_exists));

    let import_res = import_accounts_migration(
        &dst_db,
        &dst_vault,
        None,
        &AccountMigrationImportInput {
            content: exported.content.clone(),
            passphrase: "migrate-pass-2026".to_string(),
            selected_emails: vec!["work@163.com".to_string(), "alice@gmail.com".to_string()],
            conflict_strategy: "skip".to_string(),
        },
    )
    .unwrap();
    assert_eq!(import_res.imported_count, 2);
    assert_eq!(import_res.updated_count, 0);
    assert_eq!(import_res.skipped_count, 0);
    assert!(import_res.gmail_oauth_client_imported);

    let dst_accounts = dst_db.list_accounts().unwrap();
    assert_eq!(dst_accounts.len(), 2);
    let dst_163 = dst_db.get_account_by_email("work@163.com").unwrap().unwrap();
    assert_eq!(
        dst_vault.load_account_secret(&dst_163.id).unwrap().password.as_deref(),
        Some("APP_PASS_163")
    );
    let dst_gmail = dst_db.get_account_by_email("alice@gmail.com").unwrap().unwrap();
    assert_eq!(
        dst_vault
            .load_account_secret(&dst_gmail.id)
            .unwrap()
            .refresh_token
            .as_deref(),
        Some("1//refresh")
    );
    assert_eq!(
        dst_vault.load_gmail_oauth_client().unwrap().unwrap().client_id,
        "demo-client.apps.googleusercontent.com"
    );
    assert_eq!(
        dst_db.load_app_settings().unwrap().default_send_account_id.as_deref(),
        Some(dst_163.id.as_str())
    );
    assert!(!dst_db.list_folders(Some(&dst_163.id)).unwrap().is_empty());

    // 4. Re-preview shows already_exists == true; skip keeps existing local password, overwrite updates it
    dst_vault
        .save_account_secret(
            &dst_163.id,
            &AccountSecret {
                password: Some("LOCAL_NEW_PASS".to_string()),
                access_token: None,
                refresh_token: None,
                expires_at: None,
            },
        )
        .unwrap();
    let preview_again =
        preview_accounts_migration(&dst_db, &exported.content, "migrate-pass-2026").unwrap();
    assert!(preview_again.accounts.iter().all(|a| a.already_exists));

    let skip_res = import_accounts_migration(
        &dst_db,
        &dst_vault,
        None,
        &AccountMigrationImportInput {
            content: exported.content.clone(),
            passphrase: "migrate-pass-2026".to_string(),
            selected_emails: vec!["work@163.com".to_string()],
            conflict_strategy: "skip".to_string(),
        },
    )
    .unwrap();
    assert_eq!(skip_res.skipped_count, 1);
    assert_eq!(
        dst_vault.load_account_secret(&dst_163.id).unwrap().password.as_deref(),
        Some("LOCAL_NEW_PASS")
    );

    let overwrite_res = import_accounts_migration(
        &dst_db,
        &dst_vault,
        None,
        &AccountMigrationImportInput {
            content: exported.content,
            passphrase: "migrate-pass-2026".to_string(),
            selected_emails: vec!["work@163.com".to_string()],
            conflict_strategy: "overwrite".to_string(),
        },
    )
    .unwrap();
    assert_eq!(overwrite_res.updated_count, 1);
    assert_eq!(
        dst_vault.load_account_secret(&dst_163.id).unwrap().password.as_deref(),
        Some("APP_PASS_163")
    );

    drop(src_db);
    drop(dst_db);
    let _ = std::fs::remove_dir_all(&dir_src);
    let _ = std::fs::remove_dir_all(&dir_dst);
}
