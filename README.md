# MacMail (`openMail`)

基于 **Tauri 2.0 + React 19 + Rust** 构建的多账号桌面邮件客户端，兼顾 macOS Sequoia Mail 视觉体验与 Windows 11 原生特性（Mica/Acrylic 毛玻璃、DPAPI 凭据库、Snap Layouts）。

## 核心特性

- **多账号持久保活**：凭据写入操作系统安全钥匙串（Windows DPAPI Credential Manager / macOS Keychain，`macmail.win:<account_id>`）；网络中断或超时仅触发指数退避重连，绝不清除本地凭证。
- **主流邮箱深度兼容**：
  - **Gmail**：本地回环 OAuth 2.0 + PKCE + XOAUTH2，过期前 5 分钟静默续期，支持按账号配置独立 SOCKS5/HTTP 代理。
  - **163 网易邮箱**：登录时自动发送标准 RFC 2971 `IMAP ID` 握手指令，避免 `Unsafe Login` 拦截，并在发信后自动校验补写已发送文件夹（`auto_append_sent`）。
  - **iCloud / QQ / 自定义 IMAP & SMTP**：内置预设参数向导，支持自定义端口覆盖。
- **三层本地加密隔离**：
  - 凭证层：OS 钥匙串隔离 + Rust `ZeroizeOnDrop` 内存清零。
  - 数据库层：`SQLCipher` AES-256 全库加密 (`mail.db`) + 中文/英文 FTS5 极速全文检索。
  - 文件层：HKDF-SHA256 + `ChaCha20-Poly1305` 对落盘 HTML 正文与代理图片缓存加密存储。
- **远程内容隐私代理 (`mail-img://`)**：阅读器在零脚本沙箱 `iframe` 中渲染，默认拦截外链图片与 `1×1` 追踪像素；按需加载时通过 Rust 后端剥离 `Referer`/`Cookie`/真实 `User-Agent` 并经对应账号代理拉取。
- **多窗口高效写信**：支持独立写信窗口及 `Alt+1~9`（macOS 下兼容 `Option+1~9`）快捷键即时切换发件人、签名档与发信路由。

## 首次启动说明

首次打开默认进入**零账号空白引导界面**，不包含任何预置个人账号或敏感凭据：
1. 点击 **「添加第一个邮箱账号」** 接入真实邮箱；
2. 或点击 **「加载演示数据试用」** 在内存沙盒中体验 6 账号聚合视图、四分类胶囊与安全阅读器；
3. 如需接入 Gmail，可在 **「设置 → Gmail OAuth2」** 中填写你自己的 Google Cloud Desktop OAuth Client ID/Secret（或通过构建环境变量 `MACMAIL_GMAIL_CLIENT_ID` 注入）。

## 本地开发与构建

### 前置依赖
- Node.js 20+ & `pnpm`
- Rust 1.88+ (`rustup`)
- **Windows**：Microsoft Edge WebView2 Runtime & Visual Studio C++ Build Tools
- **macOS**：Xcode Command Line Tools

### 运行命令

```bash
# 安装前端依赖
pnpm install

# 启动桌面端开发模式（热重载）
pnpm tauri dev

# 运行前后端全量测试
pnpm build && pnpm test
cd src-tauri && cargo clippy --all-targets -- -D warnings && cargo test

# 构建正式安装包（macOS .dmg/.app 或 Windows .exe/.msi）
pnpm tauri build
```
