use rusqlite::Connection;

use crate::error::AppResult;

pub fn run_migrations(conn: &Connection) -> AppResult<()> {
    conn.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS accounts (
          id TEXT PRIMARY KEY,
          display_name TEXT NOT NULL,
          email TEXT NOT NULL UNIQUE,
          provider TEXT NOT NULL,
          auth_type TEXT NOT NULL,
          credential_key TEXT NOT NULL,
          imap_host TEXT NOT NULL,
          imap_port INTEGER NOT NULL,
          smtp_host TEXT NOT NULL,
          smtp_port INTEGER NOT NULL,
          proxy_url TEXT,
          auto_append_sent INTEGER DEFAULT 0,
          signature TEXT DEFAULT '',
          color_hex TEXT DEFAULT '#007aff',
          sync_status TEXT DEFAULT 'idle',
          status_detail TEXT DEFAULT '',
          last_sync_at INTEGER,
          sort_order INTEGER DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS folders (
          id TEXT PRIMARY KEY,
          account_id TEXT NOT NULL,
          remote_name TEXT NOT NULL,
          role TEXT NOT NULL,
          uid_validity INTEGER,
          highest_modseq INTEGER,
          unread_count INTEGER DEFAULT 0,
          UNIQUE(account_id, remote_name)
        );

        CREATE TABLE IF NOT EXISTS messages (
          id TEXT PRIMARY KEY,
          account_id TEXT NOT NULL,
          folder_role TEXT NOT NULL,
          uid INTEGER NOT NULL,
          message_id TEXT,
          thread_id TEXT,
          category TEXT DEFAULT 'primary',
          sender_name TEXT,
          sender_email TEXT NOT NULL,
          recipients_json TEXT NOT NULL,
          subject TEXT NOT NULL,
          snippet TEXT,
          body_text TEXT,
          body_html_path TEXT,
          received_at INTEGER NOT NULL,
          is_unread INTEGER DEFAULT 1,
          is_flagged INTEGER DEFAULT 0,
          has_attachments INTEGER DEFAULT 0,
          UNIQUE(account_id, folder_role, uid)
        );

        CREATE INDEX IF NOT EXISTS idx_messages_scope
          ON messages(folder_role, account_id, received_at DESC);
        CREATE INDEX IF NOT EXISTS idx_messages_category
          ON messages(folder_role, category, received_at DESC);
        CREATE INDEX IF NOT EXISTS idx_messages_msgid
          ON messages(account_id, message_id);

        CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
          subject, sender_name, sender_email, body_text,
          content='messages', content_rowid='rowid'
        );

        CREATE TRIGGER IF NOT EXISTS messages_ai AFTER INSERT ON messages BEGIN
          INSERT INTO messages_fts(rowid, subject, sender_name, sender_email, body_text)
          VALUES (new.rowid, new.subject, COALESCE(new.sender_name, ''), new.sender_email, COALESCE(new.body_text, ''));
        END;

        CREATE TRIGGER IF NOT EXISTS messages_ad AFTER DELETE ON messages BEGIN
          INSERT INTO messages_fts(messages_fts, rowid, subject, sender_name, sender_email, body_text)
          VALUES ('delete', old.rowid, old.subject, COALESCE(old.sender_name, ''), old.sender_email, COALESCE(old.body_text, ''));
        END;

        CREATE TRIGGER IF NOT EXISTS messages_au AFTER UPDATE ON messages BEGIN
          INSERT INTO messages_fts(messages_fts, rowid, subject, sender_name, sender_email, body_text)
          VALUES ('delete', old.rowid, old.subject, COALESCE(old.sender_name, ''), old.sender_email, COALESCE(old.body_text, ''));
          INSERT INTO messages_fts(rowid, subject, sender_name, sender_email, body_text)
          VALUES (new.rowid, new.subject, COALESCE(new.sender_name, ''), new.sender_email, COALESCE(new.body_text, ''));
        END;

        -- CJK-aware FTS5 side index (stores unigrams + bigrams + ASCII words for sub-50ms Chinese search)
        CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts_cjk USING fts5(
          message_id UNINDEXED,
          tokens,
          tokenize = 'unicode61'
        );

        CREATE TABLE IF NOT EXISTS attachments (
          id TEXT PRIMARY KEY,
          message_id TEXT NOT NULL,
          account_id TEXT NOT NULL,
          part_id TEXT NOT NULL,
          filename TEXT NOT NULL,
          mime_type TEXT NOT NULL,
          size_bytes INTEGER NOT NULL,
          content_id TEXT,
          is_inline INTEGER DEFAULT 0,
          local_cache_path TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_attachments_msg
          ON attachments(message_id);

        CREATE TABLE IF NOT EXISTS outbox_queue (
          id TEXT PRIMARY KEY,
          account_id TEXT NOT NULL,
          to_json TEXT NOT NULL,
          cc_json TEXT,
          subject TEXT NOT NULL,
          body_html TEXT NOT NULL,
          attachments_json TEXT,
          in_reply_to TEXT,
          status TEXT DEFAULT 'pending',
          retry_count INTEGER DEFAULT 0,
          last_error TEXT,
          created_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS app_settings (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS ai_digests (
          id TEXT PRIMARY KEY,
          range TEXT NOT NULL,
          range_label TEXT NOT NULL,
          account_id TEXT,
          account_label TEXT NOT NULL,
          provider_name TEXT,
          model TEXT,
          total_count INTEGER NOT NULL DEFAULT 0,
          unread_count INTEGER NOT NULL DEFAULT 0,
          used_ai INTEGER NOT NULL DEFAULT 0,
          report_json TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_ai_digests_created
          ON ai_digests(created_at DESC);

        CREATE TABLE IF NOT EXISTS contacts (
          email TEXT PRIMARY KEY,
          display_name TEXT NOT NULL DEFAULT '',
          use_count INTEGER NOT NULL DEFAULT 1,
          last_used_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_contacts_recent
          ON contacts(last_used_at DESC, use_count DESC);
        ",
    )?;

    // Idempotent column migration for existing encrypted databases
    let mut has_sort_order = false;
    {
        let mut stmt = conn.prepare("PRAGMA table_info(accounts)")?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let name: String = row.get(1)?;
            if name == "sort_order" {
                has_sort_order = true;
                break;
            }
        }
    }
    if !has_sort_order {
        conn.execute(
            "ALTER TABLE accounts ADD COLUMN sort_order INTEGER DEFAULT 0",
            [],
        )?;
    }

    Ok(())
}
