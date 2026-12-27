use serde::Deserialize;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use url::Url;

use crate::ai::extract_readable_text_from_html;
use crate::error::{AppError, AppResult};
use crate::mail::proxy_dial::{apply_proxy_to_reqwest_builder, detect_system_proxy};
use crate::models::AiTranslateResult;

const CHROME_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const BING_SESSION_TTL: Duration = Duration::from_secs(8 * 60);
const MAX_CHUNK_CHARS: usize = 900;
const MAX_TOTAL_CHARS: usize = 8000;

#[derive(Clone)]
struct BingSession {
    origin: String,
    ig: String,
    key: String,
    token: String,
    cookie_header: String,
    created_at: Instant,
}

static BING_SESSION_CACHE: OnceLock<Mutex<Option<BingSession>>> = OnceLock::new();

fn bing_cache() -> &'static Mutex<Option<BingSession>> {
    BING_SESSION_CACHE.get_or_init(|| Mutex::new(None))
}

fn clear_bing_session_cache() {
    if let Ok(mut guard) = bing_cache().lock() {
        *guard = None;
    }
}

fn build_http_client(proxy_url: Option<&str>, timeout_secs: u64) -> AppResult<reqwest::Client> {
    let builder = reqwest::Client::builder()
        .user_agent(CHROME_UA)
        .timeout(Duration::from_secs(timeout_secs))
        .redirect(reqwest::redirect::Policy::limited(5));
    let builder = apply_proxy_to_reqwest_builder(builder, proxy_url)?;
    builder
        .build()
        .map_err(|e| AppError::Network(format!("创建翻译 HTTP 客户端失败: {e}")))
}

fn map_bing_target_lang(code: &str) -> &'static str {
    match code.trim() {
        "en" => "en",
        "ja" => "ja",
        "ko" => "ko",
        _ => "zh-Hans",
    }
}

fn map_google_target_lang(code: &str) -> &'static str {
    match code.trim() {
        "en" => "en",
        "ja" => "ja",
        "ko" => "ko",
        _ => "zh-CN",
    }
}

pub fn parse_bing_translator_metadata(html: &str) -> Option<(String, String, String)> {
    let ig = {
        let marker = "IG:\"";
        let start = html.find(marker)? + marker.len();
        let end = html[start..].find('"')? + start;
        html[start..end].trim().to_string()
    };
    if ig.is_empty() {
        return None;
    }

    let abuse_marker = "params_AbusePreventionHelper";
    let abuse_pos = html.find(abuse_marker)?;
    let bracket_rel = html[abuse_pos..].find('[')?;
    let inner_start = abuse_pos + bracket_rel + 1;
    let after_bracket = &html[inner_start..];
    let comma_rel = after_bracket.find(',')?;
    let key = after_bracket[..comma_rel].trim().to_string();
    let rest = after_bracket[comma_rel + 1..].trim_start();
    let token_inner = rest.strip_prefix('"')?;
    let token_end = token_inner.find('"')?;
    let token = token_inner[..token_end].trim().to_string();

    if key.is_empty() || token.is_empty() || !key.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    Some((ig, key, token))
}

fn collect_set_cookie_header(headers: &reqwest::header::HeaderMap) -> String {
    let mut pairs = Vec::new();
    for val in headers.get_all(reqwest::header::SET_COOKIE).iter() {
        if let Ok(raw) = val.to_str() {
            if let Some(first) = raw.split(';').next() {
                let clean = first.trim();
                if !clean.is_empty() && clean.contains('=') {
                    pairs.push(clean.to_string());
                }
            }
        }
    }
    pairs.join("; ")
}

#[derive(Deserialize)]
struct BingTranslateResponseItem {
    translations: Vec<BingTranslationItem>,
}

#[derive(Deserialize)]
struct BingTranslationItem {
    text: String,
}

pub fn parse_bing_translate_json(raw: &str) -> AppResult<String> {
    let parsed: Vec<BingTranslateResponseItem> = serde_json::from_str(raw)
        .map_err(|e| AppError::Network(format!("解析微软翻译响应失败: {e}")))?;
    let text = parsed
        .first()
        .and_then(|item| item.translations.first())
        .map(|t| t.text.clone())
        .ok_or_else(|| AppError::Network("微软翻译返回了空内容".to_string()))?;
    Ok(text)
}

pub fn parse_google_gtx_json(raw: &str) -> AppResult<String> {
    let value: serde_json::Value = serde_json::from_str(raw)
        .map_err(|e| AppError::Network(format!("解析 Google 翻译响应失败: {e}")))?;
    let segments = value
        .get(0)
        .and_then(|v| v.as_array())
        .ok_or_else(|| AppError::Network("Google 翻译返回格式异常".to_string()))?;
    let mut out = String::new();
    for seg in segments {
        if let Some(piece) = seg.get(0).and_then(|v| v.as_str()) {
            out.push_str(piece);
        }
    }
    if out.is_empty() {
        return Err(AppError::Network("Google 翻译返回了空内容".to_string()));
    }
    Ok(out)
}

/// Splits multi-paragraph text into chunks no larger than `max_chars` while keeping paragraph breaks.
pub fn split_text_for_translation(text: &str, max_chars: usize) -> Vec<String> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    if trimmed.chars().count() <= max_chars {
        return vec![trimmed.to_string()];
    }

    let mut chunks = Vec::new();
    let mut current = String::new();
    let mut current_len = 0usize;

    for para in trimmed.split("\n\n") {
        let p_len = para.chars().count();
        if p_len > max_chars {
            if !current.is_empty() {
                chunks.push(std::mem::take(&mut current));
                current_len = 0;
            }
            let mut line_buf = String::new();
            let mut line_buf_len = 0usize;
            for line in para.lines() {
                let l_len = line.chars().count();
                if l_len > max_chars {
                    if !line_buf.is_empty() {
                        chunks.push(std::mem::take(&mut line_buf));
                        line_buf_len = 0;
                    }
                    let mut slice_buf = String::new();
                    let mut count = 0usize;
                    for ch in line.chars() {
                        slice_buf.push(ch);
                        count += 1;
                        if count >= max_chars {
                            chunks.push(std::mem::take(&mut slice_buf));
                            count = 0;
                        }
                    }
                    if !slice_buf.is_empty() {
                        chunks.push(slice_buf);
                    }
                    continue;
                }
                let sep_len = if line_buf.is_empty() { 0 } else { 1 };
                if line_buf_len + sep_len + l_len > max_chars && !line_buf.is_empty() {
                    chunks.push(std::mem::take(&mut line_buf));
                    line_buf_len = 0;
                }
                if !line_buf.is_empty() {
                    line_buf.push('\n');
                    line_buf_len += 1;
                }
                line_buf.push_str(line);
                line_buf_len += l_len;
            }
            if !line_buf.is_empty() {
                chunks.push(line_buf);
            }
            continue;
        }

        let sep_len = if current.is_empty() { 0 } else { 2 };
        if current_len + sep_len + p_len > max_chars && !current.is_empty() {
            chunks.push(std::mem::take(&mut current));
            current_len = 0;
        }
        if !current.is_empty() {
            current.push_str("\n\n");
            current_len += 2;
        }
        current.push_str(para);
        current_len += p_len;
    }

    if !current.is_empty() {
        chunks.push(current);
    }
    chunks
}

async fn fetch_bing_session(client: &reqwest::Client) -> AppResult<BingSession> {
    let resp = client
        .get("https://cn.bing.com/translator")
        .send()
        .await
        .map_err(|e| AppError::Network(format!("获取微软翻译会话失败: {e}")))?;

    if !resp.status().is_success() {
        return Err(AppError::Network(format!(
            "微软翻译页面返回异常状态 HTTP {}",
            resp.status().as_u16()
        )));
    }

    let final_url = resp.url().clone();
    let origin = format!(
        "{}://{}",
        final_url.scheme(),
        final_url.host_str().unwrap_or("cn.bing.com")
    );
    let cookie_header = collect_set_cookie_header(resp.headers());
    let html = resp
        .text()
        .await
        .map_err(|e| AppError::Network(format!("读取微软翻译页面失败: {e}")))?;
    let (ig, key, token) = parse_bing_translator_metadata(&html)
        .ok_or_else(|| AppError::Network("未能解析微软翻译页面令牌参数".to_string()))?;

    let session = BingSession {
        origin,
        ig,
        key,
        token,
        cookie_header,
        created_at: Instant::now(),
    };
    if let Ok(mut guard) = bing_cache().lock() {
        *guard = Some(session.clone());
    }
    Ok(session)
}

async fn get_or_refresh_bing_session(client: &reqwest::Client) -> AppResult<BingSession> {
    if let Ok(guard) = bing_cache().lock() {
        if let Some(existing) = guard.as_ref() {
            if existing.created_at.elapsed() < BING_SESSION_TTL {
                return Ok(existing.clone());
            }
        }
    }
    fetch_bing_session(client).await
}

async fn bing_translate_chunk(
    client: &reqwest::Client,
    text: &str,
    to_lang: &str,
) -> AppResult<String> {
    for attempt in 0..2 {
        let session = if attempt == 0 {
            get_or_refresh_bing_session(client).await?
        } else {
            clear_bing_session_cache();
            fetch_bing_session(client).await?
        };

        let endpoint = format!(
            "{}/ttranslatev3?isVertical=1&&IG={}&IID=translator.5028",
            session.origin, session.ig
        );
        let form = [
            ("fromLang", "auto-detect"),
            ("text", text),
            ("to", to_lang),
            ("token", session.token.as_str()),
            ("key", session.key.as_str()),
            ("tryFetchingGenderDebiasedTranslations", "true"),
        ];
        let mut req = client
            .post(&endpoint)
            .header("Origin", &session.origin)
            .header("Referer", format!("{}/translator", session.origin))
            .form(&form);
        if !session.cookie_header.is_empty() {
            req = req.header("Cookie", &session.cookie_header);
        }

        let resp = req
            .send()
            .await
            .map_err(|e| AppError::Network(format!("调用微软翻译接口失败: {e}")))?;
        let status = resp.status();
        let body = resp
            .text()
            .await
            .map_err(|e| AppError::Network(format!("读取微软翻译结果失败: {e}")))?;

        if status.is_success() {
            if let Ok(translated) = parse_bing_translate_json(&body) {
                return Ok(translated);
            }
        }

        if attempt == 0 {
            continue;
        }
        return Err(AppError::Network(format!(
            "微软翻译返回异常 (HTTP {})",
            status.as_u16()
        )));
    }

    Err(AppError::Network("微软翻译调用失败".to_string()))
}

async fn translate_with_bing(
    subject: &str,
    clipped_body: &str,
    target_lang: &str,
) -> AppResult<(String, String)> {
    // Bing China endpoint works best directly without proxy
    let client = build_http_client(None, 15)?;
    let to_lang = map_bing_target_lang(target_lang);

    let translated_subject = if subject.trim().is_empty() {
        String::new()
    } else {
        bing_translate_chunk(&client, subject.trim(), to_lang).await?
    };

    let chunks = split_text_for_translation(clipped_body, MAX_CHUNK_CHARS);
    let mut translated_parts = Vec::with_capacity(chunks.len());
    for chunk in chunks {
        let part = bing_translate_chunk(&client, &chunk, to_lang).await?;
        translated_parts.push(part);
    }
    Ok((translated_subject, translated_parts.join("\n\n")))
}

async fn google_translate_chunk(
    client: &reqwest::Client,
    text: &str,
    tl: &str,
) -> AppResult<String> {
    let mut url = Url::parse("https://translate.googleapis.com/translate_a/single")
        .map_err(|e| AppError::Internal(e.to_string()))?;
    url.query_pairs_mut()
        .append_pair("client", "gtx")
        .append_pair("sl", "auto")
        .append_pair("tl", tl)
        .append_pair("dt", "t");

    let resp = client
        .post(url)
        .form(&[("q", text)])
        .send()
        .await
        .map_err(|e| AppError::Network(format!("调用 Google 翻译失败: {e}")))?;

    let status = resp.status();
    let body = resp
        .text()
        .await
        .map_err(|e| AppError::Network(format!("读取 Google 翻译响应失败: {e}")))?;
    if !status.is_success() {
        return Err(AppError::Network(format!(
            "Google 翻译返回 HTTP {}",
            status.as_u16()
        )));
    }
    parse_google_gtx_json(&body)
}

async fn translate_with_google(
    subject: &str,
    clipped_body: &str,
    target_lang: &str,
    proxy_url: Option<&str>,
) -> AppResult<(String, String)> {
    let detected = detect_system_proxy();
    let candidates = [
        proxy_url.filter(|s| !s.trim().is_empty()),
        detected.as_deref(),
        None,
    ];
    let tl = map_google_target_lang(target_lang);
    let mut last_err: Option<AppError> = None;

    for candidate in candidates {
        let Ok(client) = build_http_client(candidate, 12) else {
            continue;
        };
        let result: AppResult<(String, String)> = async {
            let t_sub = if subject.trim().is_empty() {
                String::new()
            } else {
                google_translate_chunk(&client, subject.trim(), tl).await?
            };
            let chunks = split_text_for_translation(clipped_body, MAX_CHUNK_CHARS);
            let mut parts = Vec::with_capacity(chunks.len());
            for chunk in chunks {
                parts.push(google_translate_chunk(&client, &chunk, tl).await?);
            }
            Ok((t_sub, parts.join("\n\n")))
        }
        .await;

        match result {
            Ok(pair) => return Ok(pair),
            Err(err) => last_err = Some(err),
        }
    }

    Err(last_err.unwrap_or_else(|| AppError::Network("Google 翻译不可用".to_string())))
}

pub async fn translate_message_direct(
    message_id: &str,
    subject: &str,
    body_text: &str,
    body_html: &str,
    target_lang: &str,
    proxy_url: Option<&str>,
) -> AppResult<AiTranslateResult> {
    let source_body = {
        let plain = body_text.trim();
        if !plain.is_empty() {
            plain.to_string()
        } else {
            extract_readable_text_from_html(body_html)
        }
    };
    let clipped_body: String = source_body.chars().take(MAX_TOTAL_CHARS).collect();
    let truncated_note = if source_body.chars().count() > MAX_TOTAL_CHARS {
        "\n\n（注：原邮件较长，已截取前 8000 字符供直接翻译）"
    } else {
        ""
    };

    match translate_with_bing(subject, &clipped_body, target_lang).await {
        Ok((translated_subject, translated_body)) => Ok(AiTranslateResult {
            message_id: message_id.to_string(),
            target_lang: target_lang.to_string(),
            translated_subject: if translated_subject.is_empty() {
                subject.to_string()
            } else {
                translated_subject
            },
            translated_body: format!("{translated_body}{truncated_note}"),
            provider_name: "微软翻译".to_string(),
            model: "免费直译".to_string(),
        }),
        Err(bing_err) => {
            match translate_with_google(subject, &clipped_body, target_lang, proxy_url).await {
                Ok((translated_subject, translated_body)) => Ok(AiTranslateResult {
                    message_id: message_id.to_string(),
                    target_lang: target_lang.to_string(),
                    translated_subject: if translated_subject.is_empty() {
                        subject.to_string()
                    } else {
                        translated_subject
                    },
                    translated_body: format!("{translated_body}{truncated_note}"),
                    provider_name: "Google 翻译".to_string(),
                    model: "免费直译".to_string(),
                }),
                Err(google_err) => Err(AppError::Network(format!(
                    "直接翻译暂不可用（微软翻译：{bing_err}；Google 翻译：{google_err}）。可切换「AI 精译」或稍后重试。"
                ))),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_bing_translator_metadata() {
        let html = r#"<script>IG:"ABCDEF123456"; var params_AbusePreventionHelper = [1798366898018,"tok_xyz_99",3600000];</script>"#;
        let (ig, key, token) = parse_bing_translator_metadata(html).unwrap();
        assert_eq!(ig, "ABCDEF123456");
        assert_eq!(key, "1798366898018");
        assert_eq!(token, "tok_xyz_99");
    }

    #[test]
    fn parses_bing_and_google_json_responses() {
        let bing_raw = r#"[{"translations":[{"text":"你好，世界\nhttps://example.com","to":"zh-Hans"}]}]"#;
        assert_eq!(
            parse_bing_translate_json(bing_raw).unwrap(),
            "你好，世界\nhttps://example.com"
        );

        let google_raw = r#"[[["你好，","Hello, ",null,null,10],["世界","world",null,null,10]],null,"en"]"#;
        assert_eq!(parse_google_gtx_json(google_raw).unwrap(), "你好，世界");
    }

    #[test]
    fn splits_long_paragraphs_preserving_structure() {
        let p1 = "A".repeat(400);
        let p2 = "B".repeat(400);
        let p3 = "C".repeat(400);
        let input = format!("{p1}\n\n{p2}\n\n{p3}");
        let chunks = split_text_for_translation(&input, 900);
        assert_eq!(chunks.len(), 2);
        assert!(chunks[0].contains("\n\n"));
        assert_eq!(chunks[1], p3);
    }
}
