fn normalize_imap_attr(raw: &str) -> String {
    let trimmed = raw.trim();
    let inner = trimmed
        .strip_prefix("Custom(")
        .and_then(|s| s.strip_suffix(')'))
        .unwrap_or(trimmed);
    inner
        .trim()
        .trim_matches('"')
        .trim_start_matches('\\')
        .to_ascii_lowercase()
}

pub fn map_imap_folder_role(remote_name: &str, attributes: &[String]) -> &'static str {
    for attr in attributes {
        match normalize_imap_attr(attr).as_str() {
            "sent" => return "sent",
            "drafts" => return "drafts",
            "junk" | "spam" => return "junk",
            "trash" => return "trash",
            "archive" | "all" => return "archive",
            _ => {}
        }
    }

    let name_low = remote_name.trim().to_ascii_lowercase();
    if name_low == "inbox" {
        return "inbox";
    }
    if name_low.contains("sent")
        || name_low.contains("&xfjt0zab-")
        || remote_name.contains("已发送")
        || remote_name.contains("发件箱")
    {
        return "sent";
    }
    if name_low.contains("draft")
        || name_low.contains("&g0l6p3ux-")
        || remote_name.contains("草稿")
    {
        return "drafts";
    }
    if name_low.contains("junk")
        || name_low.contains("spam")
        || name_low.contains("&v4nxppcutvy-")
        || remote_name.contains("垃圾")
    {
        return "junk";
    }
    if name_low.contains("trash")
        || name_low.contains("deleted")
        || name_low == "bin"
        || name_low.ends_with("/bin")
        || name_low.contains("&xfjsijzk-")
        || remote_name.contains("已删除")
        || remote_name.contains("废纸篓")
    {
        return "trash";
    }
    if name_low.contains("archive") || remote_name.contains("归档") {
        return "archive";
    }
    "custom"
}

#[cfg(test)]
mod tests {
    use super::map_imap_folder_role;

    #[test]
    fn maps_rfc6154_debug_attributes_and_localized_names() {
        // async-imap NameAttribute Debug outputs do not contain leading backslashes
        assert_eq!(
            map_imap_folder_role("[Gmail]/&XfJSIJZk-", &["HasNoChildren".into(), "Trash".into()]),
            "trash"
        );
        assert_eq!(
            map_imap_folder_role("[Gmail]/&XfJT0ZAB-", &["Sent".into()]),
            "sent"
        );
        assert_eq!(
            map_imap_folder_role("[Gmail]/&g0l6P3ux-", &["Drafts".into()]),
            "drafts"
        );
        assert_eq!(
            map_imap_folder_role("[Gmail]/Spam", &["Junk".into()]),
            "junk"
        );
        assert_eq!(
            map_imap_folder_role("[Gmail]/All Mail", &["All".into()]),
            "archive"
        );
        assert_eq!(
            map_imap_folder_role("Folder", &["Custom(\"\\\\Trash\")".into()]),
            "trash"
        );

        // Fallback name matching without attributes (Gmail Bin / Chinese Modified UTF-7)
        assert_eq!(map_imap_folder_role("[Gmail]/Bin", &[]), "trash");
        assert_eq!(map_imap_folder_role("[Gmail]/&XfJSIJZk-", &[]), "trash");
        assert_eq!(map_imap_folder_role("&XfJT0ZAB-", &[]), "sent");
        assert_eq!(map_imap_folder_role("&g0l6P3ux-", &[]), "drafts");
        assert_eq!(map_imap_folder_role("&V4NXPpCuTvY-", &[]), "junk");
        assert_eq!(map_imap_folder_role("BinaryLogs", &[]), "custom");
    }
}
