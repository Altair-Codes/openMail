pub fn map_imap_folder_role(remote_name: &str, attributes: &[String]) -> &'static str {
    for attr in attributes {
        let low = attr.to_ascii_lowercase();
        if low.contains("\\sent") {
            return "sent";
        }
        if low.contains("\\drafts") {
            return "drafts";
        }
        if low.contains("\\junk") || low.contains("\\spam") {
            return "junk";
        }
        if low.contains("\\trash") {
            return "trash";
        }
        if low.contains("\\archive") || low.contains("\\all") {
            return "archive";
        }
    }

    let name_low = remote_name.trim().to_ascii_lowercase();
    if name_low == "inbox" {
        return "inbox";
    }
    if name_low.contains("sent") || remote_name.contains("已发送") || remote_name.contains("发件箱") {
        return "sent";
    }
    if name_low.contains("draft") || remote_name.contains("草稿") {
        return "drafts";
    }
    if name_low.contains("junk") || name_low.contains("spam") || remote_name.contains("垃圾") {
        return "junk";
    }
    if name_low.contains("trash") || name_low.contains("deleted") || remote_name.contains("已删除") || remote_name.contains("废纸篓") {
        return "trash";
    }
    if name_low.contains("archive") || remote_name.contains("归档") {
        return "archive";
    }
    "custom"
}
