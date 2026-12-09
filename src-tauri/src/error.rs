use serde::Serialize;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum AppError {
    #[error("数据库错误: {0}")]
    Db(#[from] rusqlite::Error),

    #[error("凭证库错误: {0}")]
    Keyring(String),

    #[error("加解密错误: {0}")]
    Crypto(String),

    #[error("网络或代理连接错误: {0}")]
    Network(String),

    #[error("邮件协议错误: {0}")]
    MailProtocol(String),

    #[error("OAuth 2.0 授权错误: {0}")]
    OAuth(String),

    #[error("参数无效: {0}")]
    InvalidInput(String),

    #[error("未找到目标记录: {0}")]
    NotFound(String),

    #[error("IO 错误: {0}")]
    Io(#[from] std::io::Error),

    #[error("内部状态错误: {0}")]
    Internal(String),
}

impl Serialize for AppError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        serializer.serialize_str(&self.to_string())
    }
}

pub type AppResult<T> = Result<T, AppError>;
