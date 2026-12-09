/// Local rule-based 4-category classifier:
/// `primary` | `transactions` | `updates` | `promotions`.
/// Runs 100% locally with zero network egress.
pub fn classify_message(
    sender_email: &str,
    subject: &str,
    body_text: &str,
    raw_headers_lower: &str,
) -> &'static str {
    let sender_low = sender_email.to_ascii_lowercase();
    let subj_low = subject.to_ascii_lowercase();
    let body_sample: String = body_text.chars().take(1500).collect();
    let body_low = body_sample.to_ascii_lowercase();
    let combined = format!("{sender_low} {subj_low} {body_low}");

    // 1. Transactions: invoices, receipts, payments, orders, express tracking
    const TRANSACTION_TERMS: &[&str] = &[
        "发票",
        "账单",
        "收据",
        "付款",
        "支付成功",
        "交易",
        "订单号",
        "运单号",
        "快递",
        "已签收",
        "消费提醒",
        "银行流水",
        "invoice",
        "receipt",
        "payment",
        "order #",
        "order confirmation",
        "billing",
        "shipment",
        "tracking number",
    ];
    if TRANSACTION_TERMS.iter().any(|t| combined.contains(t)) {
        return "transactions";
    }

    // 2. Updates: automated notifications, CI, security alerts, verification codes
    const UPDATE_TERMS: &[&str] = &[
        "验证码",
        "安全提醒",
        "登录提醒",
        "密码重置",
        "系统通知",
        "状态更新",
        "日程提醒",
        "verification code",
        "security alert",
        "two-factor",
        "2fa",
        "release v",
        "pull request",
        "issue #",
        "ci failed",
        "build succeeded",
        "password reset",
    ];
    let has_auto_header = raw_headers_lower.contains("auto-submitted:")
        || sender_low.starts_with("notifications@")
        || sender_low.starts_with("no-reply@")
        || sender_low.starts_with("noreply@");
    if UPDATE_TERMS.iter().any(|t| combined.contains(t))
        || (has_auto_header && !raw_headers_lower.contains("list-unsubscribe:"))
    {
        return "updates";
    }

    // 3. Promotions: marketing newsletters, discounts, unsubscribe headers
    const PROMO_TERMS: &[&str] = &[
        "优惠",
        "折扣",
        "限时",
        "礼遇",
        "促销",
        "立减",
        "会员专享",
        "订阅",
        "退订",
        "unsubscribe",
        "newsletter",
        "% off",
        "limited offer",
        "promo",
        "black friday",
        "what's new in",
        "what’s new in",
    ];
    let has_unsubscribe = raw_headers_lower.contains("list-unsubscribe:");
    let promo_sender = sender_low.contains("newsletter")
        || sender_low.contains("marketing")
        || sender_low.contains("promo")
        || sender_low.contains("insideapple");
    if has_unsubscribe || promo_sender || PROMO_TERMS.iter().any(|t| combined.contains(t)) {
        return "promotions";
    }

    // 4. Default human-to-human primary mail
    "primary"
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_all_four_categories_accurately() {
        assert_eq!(
            classify_message(
                "billing@notice.aliyun.com",
                "【电子发票】人民币 ¥1,280.00 发票已开具",
                "订单号 2026120900812",
                ""
            ),
            "transactions"
        );
        assert_eq!(
            classify_message(
                "notifications@github.com",
                "[tauri-apps/tauri] Release v2.13.0",
                "Release notes",
                "auto-submitted: auto-generated"
            ),
            "updates"
        );
        assert_eq!(
            classify_message(
                "newsletter@figma.com",
                "What's new in Figma: 30% off annual team plan",
                "Explore now",
                "list-unsubscribe: <https://figma.com/unsub>"
            ),
            "promotions"
        );
        assert_eq!(
            classify_message(
                "linus.chen@acme.io",
                "Q4 架构评审纪要",
                "Hi Taylor，请周五前确认架构图。",
                ""
            ),
            "primary"
        );
    }
}
