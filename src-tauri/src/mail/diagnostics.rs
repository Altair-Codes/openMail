use crate::error::AppError;
use crate::models::AccountSummary;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DiagnosisStatus {
    AuthError,
    Offline,
    Reconnecting,
}

#[derive(Debug, Clone)]
pub struct ErrorDiagnosis {
    pub status: DiagnosisStatus,
    pub category: &'static str,
    pub summary: String,
    pub raw_error: String,
}

fn contains_any(low: &str, patterns: &[&str]) -> bool {
    patterns.iter().any(|p| low.contains(p))
}

fn provider_auth_hint(provider: &str) -> &'static str {
    match provider {
        "gmail" => "请确认已开启 Google 两步验证并填入 16 位应用专用密码（非账号登录密码），或改用 OAuth 2.0 授权",
        "netease163" => "请在 163 网页端「设置 → POP3/SMTP/IMAP」开启 IMAP/SMTP 服务，并填入客户端授权码（非登录密码）",
        "qq" => "请在 QQ 邮箱「设置 → 账户 → POP3/IMAP/SMTP」开启服务并填入生成的 16 位授权码",
        "icloud" => "请前往 account.apple.com 生成并使用「App 专用密码」登录",
        _ => "请核对邮箱地址、用户名及客户端授权码/密码是否正确",
    }
}

fn is_network_like_message(low: &str) -> bool {
    contains_any(
        low,
        &[
            "timed out",
            "超时",
            "connection refused",
            "connection reset",
            "broken pipe",
            "unexpected eof",
            "network",
            "unreachable",
            "failed to lookup",
            "nodename nor servname",
            "no such host",
            "dns",
            "proxy",
            "代理",
            "tls",
            "ssl",
            "handshake",
            "certificate",
            "连接已断开",
            "连接意外关闭",
            "os error 51",
            "os error 61",
            "os error 65",
            "10061",
        ],
    )
}

pub fn diagnose_error_message(
    account: &AccountSummary,
    raw_msg: &str,
    is_oauth_err: bool,
    is_network_or_io_err: bool,
    consecutive_failures: u32,
) -> ErrorDiagnosis {
    let low = raw_msg.to_ascii_lowercase();
    let raw_error = raw_msg.to_string();

    // 1. Google OAuth 授权失效
    if contains_any(
        &low,
        &[
            "invalid_grant",
            "缺少 refresh_token",
            "缺少 gmail oauth client id",
            "缺少有效的访问令牌",
        ],
    ) {
        return ErrorDiagnosis {
            status: DiagnosisStatus::AuthError,
            category: "Google OAuth 授权失效",
            summary: "Google 授权令牌已过期或被吊销，请右键编辑账号重新发起 OAuth 2.0 授权或配置 Client ID".to_string(),
            raw_error,
        };
    }

    // 2. 本地凭证缺失
    if contains_any(
        &low,
        &["账号授权码缺失", "未找到账号凭证", "smtp 授权码缺失"],
    ) {
        return ErrorDiagnosis {
            status: DiagnosisStatus::AuthError,
            category: "本地授权码缺失",
            summary: "系统钥匙串中未找到该账号授权码，请右键编辑账号重新填入并保存".to_string(),
            raw_error,
        };
    }

    // 3. 网易安全限制 (Unsafe Login)
    if low.contains("unsafe login") {
        return ErrorDiagnosis {
            status: DiagnosisStatus::AuthError,
            category: "网易安全限制 (Unsafe Login)",
            summary: "网易服务器拦截了当前登录，请确认 163/126 网页端已开启 IMAP 服务、使用客户端授权码而非登录密码，并检查客户端安全保护设置".to_string(),
            raw_error,
        };
    }

    // 4. 账号或授权码错误
    if raw_msg.contains("AUTH_REJECTED")
        || contains_any(
            &low,
            &[
                "authenticationfailed",
                "invalid credentials",
                "login failed",
                "login error",
                "auth failed",
                "invalid login",
                "username and password not accepted",
                "application-specific password",
                "web login required",
                "not enabled",
                "535",
                "授权码",
            ],
        )
        || (is_oauth_err && !is_network_like_message(&low))
    {
        return ErrorDiagnosis {
            status: DiagnosisStatus::AuthError,
            category: "账号或授权码错误",
            summary: provider_auth_hint(&account.provider).to_string(),
            raw_error,
        };
    }

    // 5. 本地代理端口未开启 / 拒绝连接
    if let Some(proxy) = account.proxy_url.as_deref().filter(|s| !s.trim().is_empty()) {
        if contains_any(
            &low,
            &[
                "connection refused",
                "socks5 代理连接失败",
                "socks5 认证代理连接失败",
                "http 代理连接失败",
                "os error 61",
                "10061",
            ],
        ) {
            return ErrorDiagnosis {
                status: DiagnosisStatus::Offline,
                category: "代理端口未开启",
                summary: format!(
                    "无法连接配置的代理 {proxy}，请检查代理软件是否已启动及端口是否匹配，或清空独立代理改为直连"
                ),
                raw_error,
            };
        }
    }

    // 6. 代理配置异常
    if contains_any(
        &low,
        &[
            "代理 url 无效",
            "代理缺少",
            "不支持的代理协议",
            "http 代理隧道拒绝连接",
            "407",
        ],
    ) {
        return ErrorDiagnosis {
            status: DiagnosisStatus::Offline,
            category: "代理配置异常",
            summary: "请核对独立代理 URL 格式（仅支持 socks5:// 或 http://）及代理用户名密码配置".to_string(),
            raw_error,
        };
    }

    // 7. DNS 解析失败
    if contains_any(
        &low,
        &["failed to lookup", "nodename nor servname", "no such host", "dns"],
    ) {
        return ErrorDiagnosis {
            status: DiagnosisStatus::Offline,
            category: "网络断开或域名解析失败",
            summary: format!(
                "无法解析服务器域名 {}，请检查本机网络连接或核对 IMAP 服务器地址",
                account.imap_host
            ),
            raw_error,
        };
    }

    // 8. 网络连接超时 / 不可达
    if contains_any(
        &low,
        &[
            "超时",
            "timed out",
            "unreachable",
            "connection reset",
            "broken pipe",
            "connection refused",
            "os error 51",
            "os error 65",
        ],
    ) {
        let has_proxy = account
            .proxy_url
            .as_deref()
            .map(|s| !s.trim().is_empty())
            .unwrap_or(false);
        let summary = if account.provider == "gmail" && !has_proxy {
            format!(
                "直连 Gmail ({}:{}) 超时或网络不可达，国内网络环境请在账号设置中配置本地 SOCKS5/HTTP 代理或开启系统 TUN 模式",
                account.imap_host, account.imap_port
            )
        } else if let Some(proxy) = account.proxy_url.as_deref().filter(|s| !s.trim().is_empty()) {
            format!(
                "通过代理 {proxy} 连接 {}:{} 超时或被重置，请检查代理节点可用性及服务器端口",
                account.imap_host, account.imap_port
            )
        } else {
            format!(
                "连接 {}:{} 超时或被拒绝，请检查本机网络或核对 IMAP 服务器与端口配置",
                account.imap_host, account.imap_port
            )
        };
        return ErrorDiagnosis {
            status: DiagnosisStatus::Offline,
            category: "网络连接超时",
            summary,
            raw_error,
        };
    }

    // 9. TLS 握手失败 / 端口不匹配
    if contains_any(
        &low,
        &[
            "tls",
            "ssl",
            "handshake",
            "certificate",
            "unexpected eof",
            "连接意外关闭",
        ],
    ) {
        return ErrorDiagnosis {
            status: DiagnosisStatus::Offline,
            category: "TLS 握手失败或端口不匹配",
            summary: format!(
                "与 {}:{} 建立加密连接失败，请核对 IMAP 端口（通常为 993）或代理转发是否支持 TLS",
                account.imap_host, account.imap_port
            ),
            raw_error,
        };
    }

    // 10. 兜底：若为 Network/IO 错误则直接离线，否则第 1 次尝试短暂重连，连续失败再进入离线
    let status = if is_network_or_io_err || consecutive_failures >= 1 {
        DiagnosisStatus::Offline
    } else {
        DiagnosisStatus::Reconnecting
    };

    ErrorDiagnosis {
        status,
        category: "邮件服务器返回异常",
        summary: format!(
            "连接 {} ({}:{}) 时服务器返回异常，请核对邮箱服务器与端口设置",
            account.email, account.imap_host, account.imap_port
        ),
        raw_error,
    }
}

pub fn diagnose_sync_error(
    account: &AccountSummary,
    err: &AppError,
    consecutive_failures: u32,
    _heartbeat_secs: u64,
) -> ErrorDiagnosis {
    let raw_msg = err.to_string();
    let is_oauth = matches!(err, AppError::OAuth(_));
    let is_network_or_io = matches!(err, AppError::Network(_) | AppError::Io(_));
    diagnose_error_message(
        account,
        &raw_msg,
        is_oauth,
        is_network_or_io,
        consecutive_failures,
    )
}

pub fn format_diagnosis_detail(diag: &ErrorDiagnosis, heartbeat_secs: u64) -> String {
    match diag.status {
        DiagnosisStatus::AuthError => {
            format!(
                "【{}】{}（原始错误：{}）",
                diag.category, diag.summary, diag.raw_error
            )
        }
        DiagnosisStatus::Offline => {
            format!(
                "【{}】{}（每 {}s 心跳检测恢复 · 原始错误：{}）",
                diag.category, diag.summary, heartbeat_secs, diag.raw_error
            )
        }
        DiagnosisStatus::Reconnecting => {
            format!(
                "【{}】{}（2s 后自动重连 · 原始错误：{}）",
                diag.category, diag.summary, diag.raw_error
            )
        }
    }
}

pub fn diagnose_health_error(account: &AccountSummary, raw_error: &str) -> String {
    let diag = diagnose_error_message(account, raw_error, false, false, 1);
    format!("【{}】{}（详情：{}）", diag.category, diag.summary, raw_error)
}

pub fn diagnose_smtp_health_error(account: &AccountSummary, raw_error: &str) -> String {
    let low = raw_error.to_ascii_lowercase();
    let is_gmail_smtp = account.smtp_host.eq_ignore_ascii_case("smtp.gmail.com");

    if contains_any(
        &low,
        &[
            "535",
            "auth_rejected",
            "authenticationfailed",
            "invalid credentials",
            "username and password not accepted",
            "application-specific password",
            "smtp 授权码缺失",
            "smtp 登录认证失败",
            "smtp xoauth2 认证失败",
        ],
    ) {
        return format!(
            "【SMTP 认证失败】{}（详情：{}）",
            provider_auth_hint(&account.provider),
            raw_error
        );
    }

    if is_gmail_smtp
        && contains_any(
            &low,
            &[
                "超时",
                "timed out",
                "eof",
                "incomplete response",
                "connection reset",
                "broken pipe",
                "代理节点",
                "拦截",
                "握手失败",
            ],
        )
    {
        return format!(
            "【SMTP 发信端口被代理节点拦截】IMAP 收信正常，但通过代理连接 {}:{} (587/465) 被远端中断或超时（大多数代理/云服务器节点默认屏蔽出站 SMTP 端口防垃圾邮件）。解决方法：① 在代理软件切换允许 SMTP 的节点（或将 smtp.gmail.com 分流至支持 SMTP 的节点）；② 或改用 Gmail OAuth 2.0 授权（客户端将自动通过 HTTPS 443 Gmail API 发信，绕过 SMTP 端口限制）。（原始详情：{}）",
            account.smtp_host, account.smtp_port, raw_error
        );
    }

    if let Some(proxy) = account.proxy_url.as_deref().filter(|s| !s.trim().is_empty()) {
        return format!(
            "【SMTP 连接异常】通过代理 {proxy} 连接发件服务器 {}:{} 失败，请检查代理节点可用性及 SMTP 端口配置。（详情：{}）",
            account.smtp_host, account.smtp_port, raw_error
        );
    }

    format!(
        "【SMTP 连接异常】连接发件服务器 {}:{} 失败，请核对 SMTP 服务器地址、端口与网络状态。（详情：{}）",
        account.smtp_host, account.smtp_port, raw_error
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_account(provider: &str, host: &str, proxy: Option<&str>) -> AccountSummary {
        AccountSummary {
            id: "acc-test".to_string(),
            display_name: "Tester".to_string(),
            email: "tester@example.com".to_string(),
            provider: provider.to_string(),
            auth_type: "app_password".to_string(),
            imap_host: host.to_string(),
            imap_port: 993,
            smtp_host: host.replace("imap.", "smtp."),
            smtp_port: 465,
            proxy_url: proxy.map(|s| s.to_string()),
            auto_append_sent: false,
            signature: String::new(),
            color_hex: "#007aff".to_string(),
            sync_status: "idle".to_string(),
            last_sync_at: None,
            unread_count: 0,
            status_detail: None,
        }
    }

    #[test]
    fn diagnoses_proxy_port_refused() {
        let acc = sample_account("gmail", "imap.gmail.com", Some("socks5://127.0.0.1:7890"));
        let err = AppError::Network("SOCKS5 代理连接失败: Connection refused (os error 61)".to_string());
        let diag = diagnose_sync_error(&acc, &err, 1, 15);
        assert_eq!(diag.status, DiagnosisStatus::Offline);
        assert_eq!(diag.category, "代理端口未开启");
        assert!(diag.summary.contains("127.0.0.1:7890"));
        let text = format_diagnosis_detail(&diag, 15);
        assert!(text.contains("心跳"));
    }

    #[test]
    fn diagnoses_gmail_direct_timeout_suggests_proxy() {
        let acc = sample_account("gmail", "imap.gmail.com", None);
        let err = AppError::Network("连接 imap.gmail.com:993 超时".to_string());
        let diag = diagnose_sync_error(&acc, &err, 1, 15);
        assert_eq!(diag.status, DiagnosisStatus::Offline);
        assert_eq!(diag.category, "网络连接超时");
        assert!(diag.summary.contains("代理"));
    }

    #[test]
    fn diagnoses_163_unsafe_login_as_auth_error() {
        let acc = sample_account("netease163", "imap.163.com", None);
        let err = AppError::MailProtocol("Unsafe Login. Please check...".to_string());
        let diag = diagnose_sync_error(&acc, &err, 0, 15);
        assert_eq!(diag.status, DiagnosisStatus::AuthError);
        assert_eq!(diag.category, "网易安全限制 (Unsafe Login)");
    }

    #[test]
    fn diagnoses_auth_rejected_as_auth_error() {
        let acc = sample_account("qq", "imap.qq.com", None);
        let err = AppError::OAuth("AUTH_REJECTED: 账号或授权码被服务端拒绝 (535 Login fail)".to_string());
        let diag = diagnose_sync_error(&acc, &err, 0, 15);
        assert_eq!(diag.status, DiagnosisStatus::AuthError);
        assert_eq!(diag.category, "账号或授权码错误");
        assert!(diag.summary.contains("QQ 邮箱"));
    }

    #[test]
    fn diagnoses_tls_handshake_failure() {
        let acc = sample_account("custom", "mail.example.com", None);
        let err = AppError::Network("TLS 握手失败 (mail.example.com): corrupt message".to_string());
        let diag = diagnose_sync_error(&acc, &err, 1, 15);
        assert_eq!(diag.status, DiagnosisStatus::Offline);
        assert_eq!(diag.category, "TLS 握手失败或端口不匹配");
    }

    #[test]
    fn diagnoses_dns_lookup_failure() {
        let acc = sample_account("custom", "imap.invalid-host.local", None);
        let err = AppError::Network("直连 imap.invalid-host.local:993 失败: failed to lookup address information".to_string());
        let diag = diagnose_sync_error(&acc, &err, 1, 15);
        assert_eq!(diag.status, DiagnosisStatus::Offline);
        assert_eq!(diag.category, "网络断开或域名解析失败");
    }
}
