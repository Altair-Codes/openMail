use rusqlite::{params, Connection};

use crate::error::AppResult;
use crate::models::{EmailParticipant, MessageSummary};

fn is_cjk(ch: char) -> bool {
    matches!(
        ch as u32,
        0x4E00..=0x9FFF | 0x3400..=0x4DBF | 0xF900..=0xFAFF | 0x3040..=0x30FF | 0xAC00..=0xD7AF
    )
}

/// Generates space-delimited ASCII tokens + CJK unigrams/bigrams for FTS5 indexing.
pub fn build_cjk_search_tokens(text: &str) -> String {
    let mut out = String::with_capacity(text.len() * 2);
    let mut cjk_run: Vec<char> = Vec::new();
    let mut ascii_buf = String::new();

    let flush_ascii = |buf: &mut String, out: &mut String| {
        if !buf.is_empty() {
            if !out.is_empty() {
                out.push(' ');
            }
            out.push_str(&buf.to_lowercase());
            buf.clear();
        }
    };

    let flush_cjk = |run: &mut Vec<char>, out: &mut String| {
        if run.is_empty() {
            return;
        }
        for i in 0..run.len() {
            if !out.is_empty() {
                out.push(' ');
            }
            out.push(run[i]);
            if i + 1 < run.len() {
                out.push(' ');
                out.push(run[i]);
                out.push(run[i + 1]);
            }
        }
        run.clear();
    };

    for ch in text.chars() {
        if is_cjk(ch) {
            flush_ascii(&mut ascii_buf, &mut out);
            cjk_run.push(ch);
        } else if ch.is_alphanumeric() || ch == '_' || ch == '@' || ch == '.' || ch == '-' {
            flush_cjk(&mut cjk_run, &mut out);
            ascii_buf.push(ch);
        } else {
            flush_ascii(&mut ascii_buf, &mut out);
            flush_cjk(&mut cjk_run, &mut out);
        }
    }
    flush_ascii(&mut ascii_buf, &mut out);
    flush_cjk(&mut cjk_run, &mut out);
    out
}

/// Converts a user search keyword into a safe FTS5 MATCH expression.
pub fn build_fts_query(keyword: &str) -> Option<String> {
    let mut terms: Vec<String> = Vec::new();
    for raw_part in keyword.split_whitespace() {
        let mut cjk_run: Vec<char> = Vec::new();
        let mut ascii_buf = String::new();

        let push_ascii = |buf: &mut String, terms: &mut Vec<String>| {
            let cleaned: String = buf
                .chars()
                .filter(|c| c.is_alphanumeric() || *c == '_' || *c == '@' || *c == '.' || *c == '-')
                .collect();
            buf.clear();
            if !cleaned.is_empty() {
                let escaped = cleaned.replace('"', "");
                terms.push(format!("\"{escaped}\"*"));
            }
        };

        let push_cjk = |run: &mut Vec<char>, terms: &mut Vec<String>| {
            if run.is_empty() {
                return;
            }
            if run.len() == 1 {
                terms.push(format!("\"{}\"", run[0]));
            } else {
                for i in 0..(run.len() - 1) {
                    let bigram: String = [run[i], run[i + 1]].iter().collect();
                    terms.push(format!("\"{bigram}\""));
                }
            }
            run.clear();
        };

        for ch in raw_part.chars() {
            if is_cjk(ch) {
                push_ascii(&mut ascii_buf, &mut terms);
                cjk_run.push(ch);
            } else if ch.is_alphanumeric() || ch == '_' || ch == '@' || ch == '.' || ch == '-' {
                push_cjk(&mut cjk_run, &mut terms);
                ascii_buf.push(ch);
            } else {
                push_ascii(&mut ascii_buf, &mut terms);
                push_cjk(&mut cjk_run, &mut terms);
            }
        }
        push_ascii(&mut ascii_buf, &mut terms);
        push_cjk(&mut cjk_run, &mut terms);
    }

    if terms.is_empty() {
        None
    } else {
        Some(terms.join(" AND "))
    }
}

pub fn upsert_fts_cjk_entry(
    conn: &Connection,
    message_id: &str,
    subject: &str,
    sender_name: Option<&str>,
    sender_email: &str,
    body_text: Option<&str>,
) -> AppResult<()> {
    conn.execute(
        "DELETE FROM messages_fts_cjk WHERE message_id = ?1",
        params![message_id],
    )?;
    let combined = format!(
        "{} {} {} {}",
        subject,
        sender_name.unwrap_or(""),
        sender_email,
        body_text.unwrap_or("")
    );
    let tokens = build_cjk_search_tokens(&combined);
    conn.execute(
        "INSERT INTO messages_fts_cjk(message_id, tokens) VALUES (?1, ?2)",
        params![message_id, tokens],
    )?;
    Ok(())
}

pub fn search_messages_fts(
    conn: &Connection,
    keyword: &str,
    limit: usize,
) -> AppResult<Vec<MessageSummary>> {
    let Some(fts_query) = build_fts_query(keyword) else {
        return Ok(vec![]);
    };
    let capped_limit = limit.clamp(1, 200) as i64;
    let mut stmt = conn.prepare(
        "
        SELECT
          m.id, m.account_id, m.folder_role, m.uid, m.message_id, m.thread_id,
          m.category, m.sender_name, m.sender_email, m.recipients_json,
          m.subject, COALESCE(m.snippet, ''), m.received_at,
          m.is_unread, m.is_flagged, m.has_attachments
        FROM messages_fts_cjk f
        JOIN messages m ON m.id = f.message_id
        WHERE messages_fts_cjk MATCH ?1
        ORDER BY bm25(messages_fts_cjk), m.received_at DESC
        LIMIT ?2
        ",
    )?;

    let rows = stmt.query_map(params![fts_query, capped_limit], |r| {
        let recipients_json: String = r.get(9)?;
        let recipients: Vec<EmailParticipant> =
            serde_json::from_str(&recipients_json).unwrap_or_default();
        Ok(MessageSummary {
            id: r.get(0)?,
            account_id: r.get(1)?,
            folder_role: r.get(2)?,
            uid: r.get(3)?,
            message_id: r.get(4)?,
            thread_id: r.get(5)?,
            category: r.get(6)?,
            sender_name: r.get(7)?,
            sender_email: r.get(8)?,
            recipients,
            subject: r.get(10)?,
            snippet: r.get(11)?,
            received_at: r.get(12)?,
            is_unread: r.get::<_, i64>(13)? != 0,
            is_flagged: r.get::<_, i64>(14)? != 0,
            has_attachments: r.get::<_, i64>(15)? != 0,
        })
    })?;

    let mut out = Vec::new();
    for item in rows {
        out.push(item?);
    }
    Ok(out)
}
