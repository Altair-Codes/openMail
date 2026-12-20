use chrono::{Local, TimeZone};
use serde::Deserialize;
use serde_json::json;
use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

use crate::db::Database;
use crate::error::{AppError, AppResult};
use crate::mail::proxy_dial::apply_proxy_to_reqwest_builder;
use crate::models::{
    AiComposeDraft, AiComposeInput, AiDigestActionItem, AiDigestCategoryCard, AiDigestHighlight,
    AiDigestInput, AiDigestReport, AiProviderConfig, AiTestResult, AiTranslateResult,
    MessageSummary,
};
use crate::security::vault::VaultStore;

const CATEGORY_ORDER: &[(&str, &str)] = &[
    ("primary", "主要"),
    ("transactions", "交易"),
    ("updates", "更新"),
    ("promotions", "推广"),
];

pub fn mask_api_key(key: &str) -> String {
    let trimmed = key.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() <= 8 {
        return format!("{}****", chars.iter().take(2).collect::<String>());
    }
    let head: String = chars.iter().take(4).collect();
    let tail: String = chars.iter().skip(chars.len() - 4).collect();
    format!("{head}••••{tail}")
}

pub fn normalize_chat_completions_url(base_url: &str) -> AppResult<String> {
    let trimmed = base_url.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput("AI 接口 Base URL 不能为空".to_string()));
    }
    let parsed = url::Url::parse(trimmed)
        .map_err(|e| AppError::InvalidInput(format!("AI 接口地址无效: {e}")))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(AppError::InvalidInput(
            "AI 接口地址仅支持 http:// 或 https:// 协议".to_string(),
        ));
    }
    if trimmed.ends_with("/chat/completions") {
        Ok(trimmed.to_string())
    } else {
        Ok(format!("{trimmed}/chat/completions"))
    }
}

/// Remove reasoning traces wrapped in `<think>...</think>` returned by reasoning models
/// such as DeepSeek-R1, MiniMax-M series, or Qwen thinking variants.
/// Also handles orphan closing `</think>` tags and unclosed `<think>` blocks safely using ASCII lowercase indices.
pub fn strip_think_tags(raw: &str) -> String {
    let mut out = raw.to_string();
    loop {
        let low = out.to_ascii_lowercase();
        let Some(start) = low.find("<think>") else {
            // Handle orphan closing tag where the opening tag was omitted by the gateway
            if let Some(close_pos) = low.find("</think>") {
                let end = close_pos + "</think>".len();
                out.replace_range(0..end, "");
                continue;
            }
            break;
        };
        if let Some(rel_end) = low[start..].find("</think>") {
            let end = start + rel_end + "</think>".len();
            out.replace_range(start..end, "");
        } else {
            out.truncate(start);
            break;
        }
    }
    out.trim().to_string()
}

pub fn extract_json_object(raw: &str) -> Option<String> {
    let cleaned = strip_think_tags(raw);
    let stripped = cleaned
        .trim()
        .strip_prefix("```json")
        .or_else(|| cleaned.trim().strip_prefix("```JSON"))
        .or_else(|| cleaned.trim().strip_prefix("```"))
        .map(|s| s.trim_start())
        .and_then(|s| s.strip_suffix("```"))
        .unwrap_or(cleaned.trim())
        .trim();

    let start = stripped.find('{')?;
    let end = stripped.rfind('}')?;
    if end < start {
        return None;
    }
    Some(stripped[start..=end].to_string())
}

fn build_ai_http_client(proxy_url: Option<&str>, timeout_secs: u64) -> AppResult<reqwest::Client> {
    let mut builder = reqwest::Client::builder()
        .timeout(Duration::from_secs(timeout_secs))
        .redirect(reqwest::redirect::Policy::limited(3));

    match proxy_url.map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) if raw.eq_ignore_ascii_case("direct") => {
            builder = builder.no_proxy();
        }
        Some(raw) => {
            builder = apply_proxy_to_reqwest_builder(builder, Some(raw))?;
        }
        None => {
            // Leave reqwest default behavior (direct unless OS/env proxy is configured)
        }
    }

    builder
        .build()
        .map_err(|e| AppError::Network(format!("创建 AI HTTP 客户端失败: {e}")))
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct MiniMaxBaseResp {
    status_code: Option<i64>,
    status_msg: Option<String>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct OpenAiErrorBody {
    message: Option<String>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct ChatCompletionResponse {
    choices: Vec<ChatChoice>,
    base_resp: Option<MiniMaxBaseResp>,
    error: Option<OpenAiErrorBody>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct ChatChoice {
    message: ChatMessageContent,
    finish_reason: Option<String>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct ChatMessageContent {
    content: Option<serde_json::Value>,
    reasoning_content: Option<serde_json::Value>,
    reasoning: Option<serde_json::Value>,
}

fn flatten_message_content(val: Option<serde_json::Value>) -> String {
    match val {
        Some(serde_json::Value::String(s)) => s,
        Some(serde_json::Value::Array(items)) => items
            .into_iter()
            .filter_map(|item| {
                item.get("text")
                    .and_then(|t| t.as_str())
                    .map(|s| s.to_string())
            })
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

fn clamp_temperature(raw: f32) -> f32 {
    // Some providers (e.g., MiniMax) strictly require temperature in (0.0, 1.0].
    if raw <= 0.0 {
        0.1
    } else {
        raw.min(1.0)
    }
}

fn parse_chat_completion_payload(
    provider_name: &str,
    resp_text: &str,
) -> AppResult<(String, String, Option<String>)> {
    let parsed: ChatCompletionResponse = serde_json::from_str(resp_text).map_err(|e| {
        let preview: String = resp_text.chars().take(200).collect();
        AppError::Internal(format!("解析 {provider_name} 返回 JSON 失败 ({e}): {preview}"))
    })?;

    if let Some(base) = parsed.base_resp {
        if let Some(code) = base.status_code {
            if code != 0 {
                let msg = base.status_msg.unwrap_or_else(|| "未知错误".to_string());
                return Err(AppError::Network(format!(
                    "{provider_name} 接口业务错误 (code={code})：{msg}"
                )));
            }
        }
    }

    if let Some(err) = parsed.error {
        if let Some(msg) = err.message.filter(|m| !m.trim().is_empty()) {
            return Err(AppError::Network(format!(
                "{provider_name} 接口返回错误：{msg}"
            )));
        }
    }

    let first = parsed.choices.into_iter().next();
    let (raw_content, raw_reasoning, finish_reason) = match first {
        Some(choice) => {
            let content = flatten_message_content(choice.message.content);
            let reasoning = {
                let rc = flatten_message_content(choice.message.reasoning_content);
                if !rc.trim().is_empty() {
                    rc
                } else {
                    let r = flatten_message_content(choice.message.reasoning);
                    if !r.trim().is_empty() {
                        r
                    } else if content.to_ascii_lowercase().contains("<think>") {
                        content.trim().to_string()
                    } else {
                        String::new()
                    }
                }
            };
            (content, reasoning, choice.finish_reason)
        }
        None => (String::new(), String::new(), None),
    };

    Ok((
        strip_think_tags(&raw_content),
        raw_reasoning.trim().to_string(),
        finish_reason,
    ))
}

async fn execute_chat_completion_once(
    provider: &AiProviderConfig,
    api_key: &str,
    system_prompt: &str,
    user_prompt: &str,
    temperature: f32,
    max_tokens: u32,
    timeout_secs: u64,
) -> AppResult<(String, String, Option<String>)> {
    let endpoint = normalize_chat_completions_url(&provider.base_url)?;
    if provider.model.trim().is_empty() {
        return Err(AppError::InvalidInput("AI 模型名称不能为空".to_string()));
    }
    let clean_key = api_key.trim();
    if clean_key.is_empty() {
        return Err(AppError::InvalidInput(format!(
            "厂商「{}」尚未配置 API Key",
            provider.name
        )));
    }

    let client = build_ai_http_client(provider.proxy_url.as_deref(), timeout_secs)?;
    let body = json!({
        "model": provider.model.trim(),
        "messages": [
            { "role": "system", "content": system_prompt },
            { "role": "user", "content": user_prompt }
        ],
        "temperature": clamp_temperature(temperature),
        "max_tokens": max_tokens,
        "stream": false
    });

    let resp = client
        .post(&endpoint)
        .bearer_auth(clean_key)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .json(&body)
        .send()
        .await
        .map_err(|e| {
            if e.is_timeout() {
                AppError::Network(format!("请求 {} 超时（{timeout_secs}s），请检查网络或代理设置", provider.name))
            } else {
                AppError::Network(format!("连接 {} 失败: {e}", provider.name))
            }
        })?;

    let status = resp.status();
    let resp_text = resp
        .text()
        .await
        .map_err(|e| AppError::Network(format!("读取 {} 响应失败: {e}", provider.name)))?;

    if !status.is_success() {
        let preview: String = resp_text.chars().take(240).collect();
        let hint = match status.as_u16() {
            401 => "API Key 无效或已过期",
            403 => "无权限访问该模型或账户余额不足",
            404 => "接口地址或模型名称不存在，请核对 Base URL 与 Model",
            429 => "请求频率超限或额度已耗尽",
            _ => "服务端返回异常",
        };
        return Err(AppError::Network(format!(
            "{} 接口返回 HTTP {}（{}）：{}",
            provider.name,
            status.as_u16(),
            hint,
            preview
        )));
    }

    parse_chat_completion_payload(&provider.name, &resp_text)
}

pub async fn call_chat_completion(
    provider: &AiProviderConfig,
    api_key: &str,
    system_prompt: &str,
    user_prompt: &str,
    temperature: f32,
    max_tokens: u32,
    timeout_secs: u64,
) -> AppResult<String> {
    let (cleaned, reasoning, finish_reason) = execute_chat_completion_once(
        provider,
        api_key,
        system_prompt,
        user_prompt,
        temperature,
        max_tokens,
        timeout_secs,
    )
    .await?;

    if !cleaned.is_empty() {
        return Ok(cleaned);
    }

    let truncated_or_thinking =
        finish_reason.as_deref() == Some("length") || !reasoning.is_empty();

    if truncated_or_thinking {
        let retry_tokens = max_tokens.saturating_mul(2).clamp(2048, 8192);
        let retry_system = format!("{system_prompt}\n请简短思考并直接输出最终结果，避免在输出前耗尽 token 预算。");
        let (retry_cleaned, retry_reasoning, retry_finish) = execute_chat_completion_once(
            provider,
            api_key,
            &retry_system,
            user_prompt,
            temperature,
            retry_tokens,
            timeout_secs.max(60),
        )
        .await?;

        if !retry_cleaned.is_empty() {
            return Ok(retry_cleaned);
        }
        if let Some(json_in_reasoning) = extract_json_object(&retry_reasoning) {
            return Ok(json_in_reasoning);
        }
        if let Some(json_in_reasoning) = extract_json_object(&reasoning) {
            return Ok(json_in_reasoning);
        }
        let reason_hint = retry_finish
            .as_deref()
            .or(finish_reason.as_deref())
            .unwrap_or("empty");
        return Err(AppError::Network(format!(
            "{}（{}）在思考阶段耗尽了输出额度（finish_reason={reason_hint}），未能返回最终内容。建议缩小筛选范围（如选「今日」）或在「设置 → AI 助手」切换为响应更快的非深度思考模型。",
            provider.name, provider.model
        )));
    }

    Err(AppError::Network(format!(
        "{}（{}）返回了空内容，请检查模型名称或稍后重试。",
        provider.name, provider.model
    )))
}

pub async fn test_ai_provider(
    provider: &AiProviderConfig,
    api_key: &str,
) -> AppResult<AiTestResult> {
    let start = Instant::now();
    let reply = call_chat_completion(
        provider,
        api_key,
        "You are a connectivity test assistant. Reply briefly in Chinese without lengthy reasoning.",
        "请只回复：连接正常",
        0.3,
        512,
        30,
    )
    .await?;
    let latency_ms = start.elapsed().as_millis() as u64;
    let preview: String = reply.chars().take(80).collect();
    Ok(AiTestResult {
        ok: true,
        latency_ms,
        model: provider.model.clone(),
        reply_preview: preview,
    })
}

fn sender_label(msg: &MessageSummary) -> String {
    msg.sender_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(msg.sender_email.as_str())
        .to_string()
}

fn range_to_since_and_label(range: &str) -> (Option<i64>, String, usize) {
    let now = chrono::Utc::now().timestamp();
    match range {
        "today" => {
            let today_start = Local::now()
                .date_naive()
                .and_hms_opt(0, 0, 0)
                .and_then(|dt| Local.from_local_datetime(&dt).single())
                .map(|dt| dt.timestamp())
                .unwrap_or(now - 86_400);
            (Some(today_start), "今日收件箱".to_string(), 80)
        }
        "week" => (Some(now - 7 * 86_400), "近 7 天收件箱".to_string(), 80),
        _ => (None, "最近 80 封收件箱".to_string(), 80),
    }
}

pub fn build_local_digest(
    messages: &[MessageSummary],
    range_label: &str,
) -> AiDigestReport {
    let mut all_senders: HashSet<String> = HashSet::new();
    let mut unread_total = 0usize;

    let mut grouped: HashMap<&str, Vec<&MessageSummary>> = HashMap::new();
    for msg in messages {
        all_senders.insert(msg.sender_email.to_ascii_lowercase());
        if msg.is_unread {
            unread_total += 1;
        }
        let cat = match msg.category.as_str() {
            "primary" | "transactions" | "updates" | "promotions" => msg.category.as_str(),
            _ => "updates",
        };
        grouped.entry(cat).or_default().push(msg);
    }

    let mut categories = Vec::new();
    for &(cat_key, label) in CATEGORY_ORDER {
        let items = grouped.remove(cat_key).unwrap_or_default();
        let mut cat_senders: HashSet<String> = HashSet::new();
        let mut sender_counts: HashMap<String, usize> = HashMap::new();
        let mut cat_unread = 0usize;
        for m in &items {
            cat_senders.insert(m.sender_email.to_ascii_lowercase());
            let disp = sender_label(m);
            *sender_counts.entry(disp).or_insert(0) += 1;
            if m.is_unread {
                cat_unread += 1;
            }
        }
        let mut ranked_senders: Vec<(String, usize)> = sender_counts.into_iter().collect();
        ranked_senders.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        let top_senders: Vec<String> = ranked_senders.into_iter().take(3).map(|(s, _)| s).collect();

        let summary = if items.is_empty() {
            format!("{range_label}暂无「{label}」分类邮件。")
        } else {
            let sender_part = if top_senders.is_empty() {
                String::new()
            } else {
                format!("，主要来自 {}", top_senders.join("、"))
            };
            let suffix = match cat_key {
                "primary" => "。",
                "transactions" => " 的账单、订单或物流通知。",
                "updates" => " 的订阅动态、验证码与系统提醒。",
                _ => " 的优惠活动与推广资讯。",
            };
            format!(
                "来自 {} 位发件人的 {} 封邮件（{} 封未读）{sender_part}{suffix}",
                cat_senders.len(),
                items.len(),
                cat_unread
            )
        };

        let highlights: Vec<AiDigestHighlight> = items
            .iter()
            .take(4)
            .map(|m| AiDigestHighlight {
                message_id: m.id.clone(),
                sender: sender_label(m),
                subject: m.subject.clone(),
                category: cat_key.to_string(),
                received_at: m.received_at,
            })
            .collect();

        categories.push(AiDigestCategoryCard {
            category: cat_key.to_string(),
            label: label.to_string(),
            count: items.len(),
            unread_count: cat_unread,
            sender_count: cat_senders.len(),
            top_senders,
            summary,
            highlights,
        });
    }

    let overview = if messages.is_empty() {
        format!("{range_label}暂无可整理的邮件。")
    } else {
        format!(
            "{range_label}共收到 {} 封邮件（{} 封未读，来自 {} 位发件人）。点击「AI 生成摘要」可提炼核心内容与待办事项。",
            messages.len(),
            unread_total,
            all_senders.len()
        )
    };

    AiDigestReport {
        range_label: range_label.to_string(),
        total_count: messages.len(),
        unread_count: unread_total,
        sender_count: all_senders.len(),
        generated_at: chrono::Utc::now().timestamp(),
        used_ai: false,
        provider_name: None,
        model: None,
        overview,
        action_items: Vec::new(),
        categories,
        reclassified_count: 0,
        ai_error: None,
    }
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct AiDigestLlmJson {
    overview: Option<String>,
    category_summaries: HashMap<String, String>,
    action_items: Vec<AiDigestLlmAction>,
    reclassifications: Vec<AiDigestReclassifyItem>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct AiDigestLlmAction {
    index: Option<usize>,
    title: String,
    detail: String,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct AiDigestReclassifyItem {
    index: usize,
    category: String,
}

fn parse_digest_llm_response(raw: &str) -> Option<AiDigestLlmJson> {
    let json_str = extract_json_object(raw)?;
    serde_json::from_str::<AiDigestLlmJson>(&json_str).ok()
}

pub async fn generate_mail_digest(
    db: &Database,
    vault: &dyn VaultStore,
    input: &AiDigestInput,
    provider_opt: Option<&AiProviderConfig>,
) -> AppResult<AiDigestReport> {
    let (since_ts, range_label, limit) = range_to_since_and_label(&input.range);
    let mut messages = db.list_recent_inbox_messages(
        input.account_id.as_deref(),
        since_ts,
        limit,
    )?;

    let mut report = build_local_digest(&messages, &range_label);

    if !input.use_ai || messages.is_empty() {
        return Ok(report);
    }

    let Some(provider) = provider_opt else {
        report.ai_error = Some("尚未配置默认 AI 厂商，当前展示本地精确统计摘要。".to_string());
        return Ok(report);
    };

    let Some(api_key) = vault.load_ai_api_key(&provider.id)? else {
        report.ai_error = Some(format!(
            "厂商「{}」尚未存入 API Key，当前展示本地精确统计摘要。",
            provider.name
        ));
        return Ok(report);
    };

    let mut lines = Vec::with_capacity(messages.len().min(50));
    for (idx, m) in messages.iter().take(50).enumerate() {
        let snippet: String = m.snippet.chars().take(80).collect();
        let flag = if m.is_unread { "未读" } else { "已读" };
        lines.push(format!(
            "[{idx}] ({flag}|当前:{}) 发件人:{} | 主题:{} | 摘要:{}",
            m.category,
            sender_label(m),
            m.subject,
            snippet
        ));
    }

    let system_prompt = "你是专业的中文邮件整理助手。请直接输出最终结果，无需冗长思考。请根据用户提供的邮件列表，输出一个严格的 JSON 对象，不要包含 Markdown 围栏或多余说明。JSON 结构为：{\"overview\":\"2-3句总体摘要\",\"category_summaries\":{\"primary\":\"主要邮件自然语言总结\",\"transactions\":\"交易邮件自然语言总结\",\"updates\":\"更新邮件自然语言总结\",\"promotions\":\"推广邮件自然语言总结\"},\"action_items\":[{\"index\":0,\"title\":\"简短待办标题\",\"detail\":\"一句话说明\"}],\"reclassifications\":[{\"index\":0,\"category\":\"primary|transactions|updates|promotions\"}]}。其中 action_items 最多 5 条，reclassifications 仅列出你认为当前分类明显不准的邮件。";
    let user_prompt = format!(
        "范围：{range_label}，本地共 {} 封邮件（以下提供最新 {} 封供提炼，请保持简洁准确）：\n{}",
        messages.len(),
        lines.len(),
        lines.join("\n")
    );

    match call_chat_completion(
        provider,
        api_key.as_str(),
        system_prompt,
        &user_prompt,
        0.3,
        4096,
        90,
    )
    .await
    {
        Ok(raw) => {
            if let Some(parsed) = parse_digest_llm_response(&raw) {
                let mut reclassified_count = 0usize;
                if input.apply_reclassify && !parsed.reclassifications.is_empty() {
                    for rec in &parsed.reclassifications {
                        if let Some(msg) = messages.get_mut(rec.index) {
                            let target_cat = rec.category.trim().to_ascii_lowercase();
                            if matches!(
                                target_cat.as_str(),
                                "primary" | "transactions" | "updates" | "promotions"
                            ) && msg.category != target_cat
                            {
                                if db.update_message_category(&msg.id, &target_cat).is_ok() {
                                    msg.category = target_cat;
                                    reclassified_count += 1;
                                }
                            }
                        }
                    }
                    // Rebuild accurate local counts after reclassifying
                    report = build_local_digest(&messages, &range_label);
                }

                if let Some(ov) = parsed.overview.filter(|s| !s.trim().is_empty()) {
                    report.overview = ov.trim().to_string();
                }
                for card in &mut report.categories {
                    if let Some(s) = parsed
                        .category_summaries
                        .get(&card.category)
                        .filter(|s| !s.trim().is_empty())
                    {
                        card.summary = s.trim().to_string();
                    }
                }
                report.action_items = parsed
                    .action_items
                    .into_iter()
                    .filter(|a| !a.title.trim().is_empty())
                    .take(5)
                    .map(|a| {
                        let msg_id = a.index.and_then(|i| messages.get(i)).map(|m| m.id.clone());
                        AiDigestActionItem {
                            message_id: msg_id,
                            title: a.title.trim().to_string(),
                            detail: a.detail.trim().to_string(),
                        }
                    })
                    .collect();
                report.used_ai = true;
                report.provider_name = Some(provider.name.clone());
                report.model = Some(provider.model.clone());
                report.reclassified_count = reclassified_count;
                report.ai_error = None;
            } else {
                // Plain text fallback if a model did not strictly return JSON
                report.overview = raw;
                report.used_ai = true;
                report.provider_name = Some(provider.name.clone());
                report.model = Some(provider.model.clone());
            }
        }
        Err(err) => {
            report.ai_error = Some(err.to_string());
        }
    }

    Ok(report)
}

#[derive(Deserialize)]
struct AiComposeJson {
    subject: Option<String>,
    body: Option<String>,
}

fn tone_description(tone: &str) -> &'static str {
    match tone {
        "concise" => "简洁高效、直击要点，控制篇幅",
        "friendly" => "友好亲切、自然真诚，适合同事或熟人沟通",
        "english" => "地道专业的商务英文（主题和正文均使用英文）",
        "polish" => "保持原意的基础上润色当前正文，使表达更清晰得体",
        _ => "正式商务、礼貌专业、结构清晰（含称呼、分段正文、行动项与礼貌结语）",
    }
}

pub async fn generate_ai_compose(
    provider: &AiProviderConfig,
    api_key: &str,
    input: &AiComposeInput,
    reply_context: Option<&str>,
) -> AppResult<AiComposeDraft> {
    let prompt_text = input.prompt.trim();
    if prompt_text.is_empty() && input.tone != "polish" {
        return Err(AppError::InvalidInput("请输入你想写的邮件主题或要点".to_string()));
    }
    if input.tone == "polish"
        && input.current_body.as_deref().unwrap_or("").trim().is_empty()
        && prompt_text.is_empty()
    {
        return Err(AppError::InvalidInput("请先输入需要润色的正文或补充要求".to_string()));
    }

    let system_prompt = "你是资深商务邮件写作助手。请根据用户主题和要求撰写规范的电子邮件，严格只返回一个 JSON 对象：{\"subject\":\"邮件主题\",\"body\":\"规范的纯文本邮件正文（含称呼、分段内容与礼貌结语，不要包含多余签名档因为客户端会自动附带）\"}。不要输出 Markdown 代码块或其他说明。";

    let mut sections = vec![format!("风格要求：{}", tone_description(&input.tone))];
    if !prompt_text.is_empty() {
        sections.push(format!("用户主题/要点：{prompt_text}"));
    }
    if let Some(to) = input.recipient_hint.as_deref().filter(|s| !s.trim().is_empty()) {
        sections.push(format!("收件人：{to}"));
    }
    if let Some(subj) = input.current_subject.as_deref().filter(|s| !s.trim().is_empty()) {
        sections.push(format!("当前已有主题：{subj}"));
    }
    if let Some(body) = input.current_body.as_deref().filter(|s| !s.trim().is_empty()) {
        let trimmed: String = body.chars().take(1500).collect();
        sections.push(format!("当前正文草稿：\n{trimmed}"));
    }
    if let Some(ctx) = reply_context.filter(|s| !s.trim().is_empty()) {
        let trimmed: String = ctx.chars().take(1200).collect();
        sections.push(format!("需回复/参考的原邮件：\n{trimmed}"));
    }

    let raw = call_chat_completion(
        provider,
        api_key,
        system_prompt,
        &sections.join("\n\n"),
        0.6,
        2048,
        60,
    )
    .await?;

    let (subject, body) = if let Some(json_str) = extract_json_object(&raw) {
        if let Ok(parsed) = serde_json::from_str::<AiComposeJson>(&json_str) {
            let s = parsed
                .subject
                .map(|v| v.trim().to_string())
                .filter(|v| !v.is_empty())
                .or_else(|| input.current_subject.clone())
                .unwrap_or_else(|| prompt_text.chars().take(40).collect());
            let b = parsed
                .body
                .map(|v| v.trim().to_string())
                .filter(|v| !v.is_empty())
                .unwrap_or_else(|| raw.clone());
            (s, b)
        } else {
            (
                input
                    .current_subject
                    .clone()
                    .unwrap_or_else(|| prompt_text.chars().take(40).collect()),
                raw,
            )
        }
    } else {
        (
            input
                .current_subject
                .clone()
                .unwrap_or_else(|| prompt_text.chars().take(40).collect()),
            raw,
        )
    };

    Ok(AiComposeDraft {
        subject,
        body,
        provider_name: provider.name.clone(),
        model: provider.model.clone(),
    })
}

fn strip_html_block_tag(raw: &str, tag_name: &str) -> String {
    let open_pat = format!("<{tag_name}");
    let close_pat = format!("</{tag_name}>");
    let mut out = raw.to_string();
    loop {
        let low = out.to_ascii_lowercase();
        let Some(start) = low.find(&open_pat) else {
            break;
        };
        if let Some(rel_end) = low[start..].find(&close_pat) {
            let end = start + rel_end + close_pat.len();
            out.replace_range(start..end, "\n");
        } else {
            out.truncate(start);
            break;
        }
    }
    out
}

fn decode_basic_html_entities(text: &str) -> String {
    text.replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
}

/// Safely extract readable plain text from email HTML using ASCII-lowercase tag scans
/// so UTF-8 multibyte indices can never panic.
pub fn extract_readable_text_from_html(html: &str) -> String {
    let cleaned = strip_html_block_tag(html, "script");
    let cleaned = strip_html_block_tag(&cleaned, "style");

    let mut out = String::with_capacity(cleaned.len());
    let mut in_tag = false;
    let mut tag_buf = String::new();

    for ch in cleaned.chars() {
        if in_tag {
            if ch == '>' {
                in_tag = false;
                let tag_low = tag_buf.trim().to_ascii_lowercase();
                let name = tag_low
                    .trim_start_matches('/')
                    .split_whitespace()
                    .next()
                    .unwrap_or("");
                if matches!(
                    name,
                    "br" | "p" | "div" | "tr" | "li" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6"
                        | "blockquote" | "section" | "article" | "header" | "footer"
                ) {
                    out.push('\n');
                }
                tag_buf.clear();
            } else {
                tag_buf.push(ch);
            }
        } else if ch == '<' {
            in_tag = true;
            tag_buf.clear();
        } else {
            out.push(ch);
        }
    }

    let decoded = decode_basic_html_entities(&out);
    let mut lines = Vec::new();
    let mut last_blank = false;
    for raw_line in decoded.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() {
            if !last_blank && !lines.is_empty() {
                lines.push(String::new());
                last_blank = true;
            }
        } else {
            lines.push(trimmed.to_string());
            last_blank = false;
        }
    }
    lines.join("\n").trim().to_string()
}

fn target_lang_label(code: &str) -> &'static str {
    match code.trim() {
        "en" => "English (英文)",
        "ja" => "日本語 (日文)",
        "ko" => "한국어 (韩文)",
        _ => "简体中文",
    }
}

#[derive(Deserialize)]
struct AiTranslateJson {
    subject: Option<String>,
    body: Option<String>,
}

pub async fn generate_ai_translation(
    provider: &AiProviderConfig,
    api_key: &str,
    message_id: &str,
    subject: &str,
    body_text: &str,
    body_html: &str,
    target_lang: &str,
) -> AppResult<AiTranslateResult> {
    let source_body = {
        let plain = body_text.trim();
        if !plain.is_empty() {
            plain.to_string()
        } else {
            extract_readable_text_from_html(body_html)
        }
    };
    let clipped_body: String = source_body.chars().take(8000).collect();
    let truncated_note = if source_body.chars().count() > 8000 {
        "\n\n（注：原邮件较长，已截取前 8000 字符供翻译）"
    } else {
        ""
    };

    let lang_name = target_lang_label(target_lang);
    let system_prompt = format!(
        "你是专业电子邮件翻译助手。请直接输出最终结果，无需冗长思考。将以下邮件主题和正文准确翻译为{lang_name}，保留原有分段结构，严禁篡改验证码、用户名、密码重置链接、URL、邮箱地址、订单号、金额与日期。严格只返回一个 JSON 对象：{{\"subject\":\"翻译后的主题\",\"body\":\"翻译后的纯文本正文\"}}，不要输出 Markdown 围栏或多余说明。"
    );
    let user_prompt = format!("主题：{subject}\n\n正文：\n{clipped_body}");

    let raw = call_chat_completion(
        provider,
        api_key,
        &system_prompt,
        &user_prompt,
        0.3,
        4096,
        75,
    )
    .await?;

    let (translated_subject, mut translated_body) = if let Some(json_str) = extract_json_object(&raw)
    {
        if let Ok(parsed) = serde_json::from_str::<AiTranslateJson>(&json_str) {
            let s = parsed
                .subject
                .map(|v| v.trim().to_string())
                .filter(|v| !v.is_empty())
                .unwrap_or_else(|| subject.to_string());
            let b = parsed
                .body
                .map(|v| v.trim().to_string())
                .filter(|v| !v.is_empty())
                .unwrap_or_else(|| raw.clone());
            (s, b)
        } else {
            (subject.to_string(), raw)
        }
    } else {
        (subject.to_string(), raw)
    };

    if !truncated_note.is_empty() && !translated_body.contains("8000") {
        translated_body.push_str(truncated_note);
    }

    Ok(AiTranslateResult {
        message_id: message_id.to_string(),
        target_lang: target_lang.trim().to_string(),
        translated_subject,
        translated_body,
        provider_name: provider.name.clone(),
        model: provider.model.clone(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn masks_api_key_and_normalizes_endpoint_url() {
        assert_eq!(mask_api_key("sk-1234567890abcdef"), "sk-1••••cdef");
        assert_eq!(mask_api_key("short"), "sh****");
        assert_eq!(mask_api_key(""), "");

        assert_eq!(
            normalize_chat_completions_url("https://api.deepseek.com").unwrap(),
            "https://api.deepseek.com/chat/completions"
        );
        assert_eq!(
            normalize_chat_completions_url("https://api.minimaxi.com/v1/").unwrap(),
            "https://api.minimaxi.com/v1/chat/completions"
        );
        assert_eq!(
            normalize_chat_completions_url("https://open.bigmodel.cn/api/paas/v4/chat/completions").unwrap(),
            "https://open.bigmodel.cn/api/paas/v4/chat/completions"
        );
        assert!(normalize_chat_completions_url("ftp://example.com").is_err());
    }

    #[test]
    fn strips_think_tags_including_orphan_close_and_extracts_json() {
        let raw = "<think>reasoning step 1</think>\n```json\n{\"subject\":\"会议确认\",\"body\":\"您好，...\"}\n```";
        assert_eq!(
            strip_think_tags(raw),
            "```json\n{\"subject\":\"会议确认\",\"body\":\"您好，...\"}\n```"
        );
        let extracted = extract_json_object(raw).unwrap();
        assert_eq!(extracted, "{\"subject\":\"会议确认\",\"body\":\"您好，...\"}");

        let orphan = "中文思考内容... </think>\n最终答复";
        assert_eq!(strip_think_tags(orphan), "最终答复");
    }

    #[test]
    fn parses_minimax_base_resp_error_and_reasoning_length_exhaustion() {
        let biz_err = r#"{"base_resp":{"status_code":1004,"status_msg":"login fail"}}"#;
        let err = parse_chat_completion_payload("MiniMax", biz_err).unwrap_err();
        assert!(err.to_string().contains("1004"));
        assert!(err.to_string().contains("login fail"));

        let length_cut = r#"{"choices":[{"finish_reason":"length","message":{"content":"","reasoning_content":"let me analyze..."}}]}"#;
        let (content, reasoning, finish) =
            parse_chat_completion_payload("MiniMax", length_cut).unwrap();
        assert!(content.is_empty());
        assert_eq!(reasoning, "let me analyze...");
        assert_eq!(finish.as_deref(), Some("length"));
    }

    #[test]
    fn extracts_readable_text_from_email_html_safely() {
        let html = "<div><style>.x{color:red}</style><script>alert(1)</script><p>Hello <b>RackNerd</b>!</p><p>Code: 123456 &amp; ok</p></div>";
        assert_eq!(
            extract_readable_text_from_html(html),
            "Hello RackNerd!\n\nCode: 123456 & ok"
        );
    }

    #[test]
    fn builds_accurate_local_digest_counts() {
        let msgs = vec![
            MessageSummary {
                id: "m1".to_string(),
                account_id: "a1".to_string(),
                folder_role: "inbox".to_string(),
                uid: 1,
                message_id: None,
                thread_id: None,
                category: "transactions".to_string(),
                sender_name: Some("Steam".to_string()),
                sender_email: "noreply@steampowered.com".to_string(),
                recipients: vec![],
                subject: "收据".to_string(),
                snippet: "感谢购买".to_string(),
                received_at: 100,
                is_unread: true,
                is_flagged: false,
                has_attachments: false,
            },
            MessageSummary {
                id: "m2".to_string(),
                account_id: "a1".to_string(),
                folder_role: "inbox".to_string(),
                uid: 2,
                message_id: None,
                thread_id: None,
                category: "updates".to_string(),
                sender_name: Some("GitHub".to_string()),
                sender_email: "noreply@github.com".to_string(),
                recipients: vec![],
                subject: "Release".to_string(),
                snippet: "v0.1.9".to_string(),
                received_at: 200,
                is_unread: false,
                is_flagged: false,
                has_attachments: false,
            },
        ];

        let report = build_local_digest(&msgs, "今日收件箱");
        assert_eq!(report.total_count, 2);
        assert_eq!(report.unread_count, 1);
        assert_eq!(report.sender_count, 2);
        let tx = report.categories.iter().find(|c| c.category == "transactions").unwrap();
        assert_eq!(tx.count, 1);
        assert_eq!(tx.unread_count, 1);
        assert_eq!(tx.top_senders, vec!["Steam".to_string()]);
    }
}
