# openMail

基于 **Tauri 2.0 + React 19 + Rust** 构建的跨平台多账号桌面邮件客户端，兼顾 macOS Sequoia Mail 视觉体验与 Windows 11 原生特性（Mica/Acrylic 毛玻璃、DPAPI 凭据库、Snap Layouts 与应用内签名热更新）。

> **最新版本**：`v0.1.13` · **下载与更新**：[GitHub Releases](https://github.com/Altair-Codes/openMail/releases/latest)

---

## 核心特性

### 1. 多账号持久保活与主流邮箱深度兼容
- **Gmail**：支持 **Google 16 位应用专用密码**（自动去空格、免 OAuth Client ID）与 **OAuth 2.0 + PKCE + XOAUTH2**；内置系统代理自动识别，支持按账号配置独立代理。
- **163 网易邮箱**：自动发送 RFC 2971 `IMAP ID` 握手指令，避免 `Unsafe Login` 拦截；发信后自动校验并补写已发送文件夹。
- **iCloud / QQ / 自定义 IMAP & SMTP**：内置预设参数向导，支持自定义服务器与端口覆盖。
- **账号管理与交互**：
  - 侧边栏「邮箱账号」区块支持**整体折叠/展开**（记住上次状态），单个账号**单击展开/收起目录**、上下拖拽调整 `Alt+1~9` 快捷键顺序；
  - 右键菜单内直接提供 **12 色预设 + 彩虹自定义色盘**（即时生效、零重连）；
  - 顶栏 **「写邮件」分体按钮**支持点开下拉自选发件邮箱，并可在设置中指定 **「默认发信邮箱」**；
  - 设置弹窗支持 **`Esc` 与遮罩点击关闭**，从单账号入口进入时仅显示该账号设置，从顶部全局入口进入时采用**左右分栏**管理全部账号。

### 2. 三层本地加密隔离与凭据查看安全锁
- **凭证层**：OS 钥匙串隔离（Windows DPAPI Credential Manager / macOS Keychain，`openmail:<account_id>`）+ Rust `ZeroizeOnDrop` 内存清零；断网/超时仅退避重连，绝不清除本地凭证。
- **凭据查看安全锁（PIN / 解锁密码）**：已存入钥匙串的 16 位应用专用密码/授权码，支持在账号设置中点击 **「解锁查看已存密码」** 只读核对与一键复制；采用 **PBKDF2-HMAC-SHA256**（16 字节随机盐、120,000 次迭代）加盐哈希存储，连续输错 5 次锁定 60 秒，展示 30 秒后自动隐藏。
- **数据库层**：`SQLCipher` AES-256 全库加密（`mail.db`）+ 中英文 FTS5 极速全文检索。
- **文件层**：HKDF-SHA256 + `ChaCha20-Poly1305` 加密落盘 HTML 正文与代理图片缓存。

### 3. 多厂商 AI 助手（直连钥匙串、无硬编码密钥）
- **支持厂商预设**：内置 **DeepSeek**、**Kimi (Moonshot)**、**智谱 GLM (BigModel)**、**MiniMax**、**通义千问 (DashScope)** 与 **OpenAI / 自定义兼容接口**（均走标准 `/chat/completions`）。
- **安全与代理**：各厂商 API Key 加密存入系统钥匙串，界面仅展示脱敏预览；支持按厂商独立设置 Base URL、模型名与直连/跟随系统/自定义代理，并提供一键 **「测试连接」**。
- **Apple Mail 风格 AI 邮件摘要与整理**：顶栏、列表头部与左侧 **「AI 摘要」专属栏目**均可查看与生成 `今日` / `近 7 天` / `最近 80 封` 摘要（加密保存历史记录及精确生成时间，保留最新 50 条）；误关弹窗后仍在后台继续执行，并支持随时 **「停止生成」** 中止释放后台任务。
- **写邮件 AI 帮写模式**：写信窗口工具栏点击 **「AI 帮写」**，输入主题或要点并选择风格（`正式商务` / `简洁高效` / `友好亲切` / `英文邮件` / `润色当前正文`），自动生成带称呼与落款的规范主题和正文（回复时自动携带上下文，不覆盖底部账号签名档），支持一键 **「撤销 AI 生成」**；发件人改为清晰去重下拉列表，收件人/抄送支持整体胶囊标识与多地址粘贴拆分。
- **一键翻译邮件**：阅读页点击 **「一键翻译」** 自动识别语种（外文默认译简体中文、中文默认译英文），支持 **「仅译文 / 双语对照 / 查看原文」** 三态切换、多语种切换与本地内存缓存复用，兼容 MiniMax / DeepSeek-R1 / Kimi 等思考型模型。

### 4. 隐私阅读沙箱与清晰未读视觉
- **零脚本沙箱阅读**：邮件正文在禁用脚本的 `iframe` 中渲染，并始终拦截 `1×1` 追踪像素。
- **远程图片代理开关**：阅读页顶部隐私条与全局设置均提供 **「自动加载」** 开关——关闭时默认拦截并按封手动点击加载，打开后直接经本地隐私代理（`mail-img://`）剥离 `Referer`/`Cookie`/真实 `User-Agent` 后自动安全加载。
- **清晰未读标识**：未读邮件采用浅蓝底纹 + 左侧 3px 蓝边 + **「未读」** 徽章，与左侧账号标识色条清晰区分。

---

## Windows 安装与使用中文教程

### 第一步：下载安装包
1. 打开 [GitHub Releases 最新版本页面](https://github.com/Altair-Codes/openMail/releases/latest)。
2. 在页面下方的 **Assets** 列表中选择其一（推荐第一种）：
   - **推荐**：`openMail_<版本号>_x64-setup.exe`（NSIS 安装包，**简体中文安装向导**，支持自动热更新）
   - 备选：`openMail_<版本号>_x64_zh-CN.msi`（Windows MSI 安装包，简体中文）

> 提示：openMail 依赖系统内置的 **Microsoft Edge WebView2 Runtime**（Windows 11 已自带；若使用较老的 Windows 10 提示缺少组件，安装向导会自动提示或可前往 [微软官网下载 WebView2](https://developer.microsoft.com/microsoft-edge/webview2/)）。

### 第二步：处理 Windows SmartScreen 安全提示（首次安装常见）
由于开源构建未购买昂贵的商业 EV 代码签名证书，首次双击安装包时可能会弹出蓝色 **「Windows 已保护你的电脑」** 提示：
1. 点击弹窗中的 **「更多信息」**；
2. 确认应用名称为 `openMail` 后，点击 **「仍要运行」**；
3. 随后进入**简体中文安装向导**，按提示点击「下一步」→ 选择安装目录（默认或自定义如 `D:\tool\openMail`）→「安装」→「完成」即可。

### 第三步：首次启动与绑定邮箱
打开 `openMail` 后默认进入简洁的零账号引导界面（不会预置任何个人账号）：
1. 点击 **「添加第一个邮箱账号」**（或侧边栏「邮箱账号」右侧的 **`+`**）；
2. 根据邮箱类型填写凭据：

| 邮箱类型 | 推荐认证方式 | 服务器与端口（默认值） | 代理建议 |
| --- | --- | --- | --- |
| **163 网易邮箱** | 客户端授权码（在网易网页版设置 → POP3/SMTP/IMAP 中开启并生成） | IMAP `imap.163.com:993` / SMTP `smtp.163.com:465` | **留空（直连）** |
| **QQ 邮箱** | 客户端授权码（在 QQ 邮箱设置 → 账户中开启 IMAP/SMTP 并生成） | IMAP `imap.qq.com:993` / SMTP `smtp.qq.com:465` | **留空（直连）** |
| **iCloud 邮箱** | App 专用密码（在 Apple ID 账户安全页生成） | IMAP `imap.mail.me.com:993` / SMTP `smtp.mail.me.com:587` | 留空或跟随系统 |
| **Gmail** | **16 位应用专用密码**（免 OAuth Client ID，打开 Google 两步验证后在[应用专用密码页](https://myaccount.google.com/apppasswords)生成，带不带空格均可） | IMAP `imap.gmail.com:993` / SMTP `smtp.gmail.com:465` | 点 **「跟随系统」** 或填入本机代理端口（如 `http://127.0.0.1:7897`） |

> **常见排错：Gmail 显示「IMAP 正常 · SMTP 失败」**
> - 说明收邮件已完全正常，但你当前的代理节点在服务端屏蔽了出站 SMTP 端口（`465` / `587`）。
> - 在代理软件中切换至一个未封禁 SMTP 端口的节点，并将账号设置里的 SMTP 端口设为 `465`，再点「一键连通性体检」即可验证发信。

### 第四步：配置 AI 助手（可选）
1. 点击主窗口右上角 **设置图标 ⚙️ → 「AI 助手」**；
2. 在左侧选择常用厂商（**DeepSeek**、**Kimi**、**智谱 GLM**、**MiniMax**、**通义千问** 或 **OpenAI / 自定义**）；
3. 粘贴对应的 **API Key**（国内厂商默认已选 **「直连」**，海外厂商可点「跟随系统」）；
4. 点击 **「测试连接」** 确认返回绿色延迟信息后，点击 **「保存并设为默认」**；
5. 随后即可使用顶栏/列表的 **「AI 摘要」** 整理今日邮件，或在 **「写邮件」** 窗口开启 **「AI 帮写」**。

### 第五步：查看已存授权码（安全锁）与默认发信邮箱
- **查看已存 16 位应用专用密码**：进入单账号设置 → 点击密码栏上方 **「解锁查看已存密码」** → 首次按提示设置 4–32 位 PIN 码或解锁密码，验证后即可只读查看与复制（30 秒自动隐藏；也可在全局设置「外观与沙盒」中修改或移除安全锁）。
- **设置默认发信邮箱**：在 **「设置 → 外观与沙盒 → 默认发信邮箱」** 选择，或在账号编辑页顶栏点 **「设为默认发信」**；点顶栏 **「写邮件」** 右侧 `▾` 下拉可随时指定任意账号撰写。

### 第六步：应用内一键热更新
后续发布新版本后，无需重新下载安装包：
1. 点击右上角 **设置图标 ⚙️ → 「外观与沙盒」→ 「软件更新 (GitHub Release)」**；
2. 如需走代理拉取 GitHub，可在「更新下载代理」留空（自动识别 Windows 系统代理）或填入本机端口（如 `http://127.0.0.1:7897`）；
3. 点击 **「检查更新」** → **「立即下载并重启更新」**，校验签名后自动完成升级重启。

### 卸载与数据说明
- 可通过 **Windows 设置 → 应用 → 已安装的应用 → openMail** 或安装目录下的 `uninstall.exe` 卸载。
- 邮件数据库与加密缓存保存在 `%APPDATA%\org.openmail.desktop\`，账号密码与 AI API Key 保存在 Windows 凭据管理器中（条目以 `openmail:` 开头）。

---

## macOS 安装说明
1. 在 [GitHub Releases](https://github.com/Altair-Codes/openMail/releases/latest) 下载 `openMail_<版本号>_aarch64.dmg`（Apple Silicon）。
2. 打开 `.dmg`，将 `openMail` 拖入 `Applications`（应用程序）文件夹。
3. 若首次启动提示无法验证开发者，可在 **系统设置 → 隐私与安全性** 中点击 **「仍要打开」**，或在终端执行：
   ```bash
   xattr -dr com.apple.quarantine /Applications/openMail.app
   ```

---

## 本地开发与源码构建

### 前置依赖
- **Node.js 20+** & **`pnpm` 10+**（若本机为 pnpm 9，请加 `--ignore-workspace`）
- **Rust stable**（推荐通过 `rustup` 安装）
- **Windows 编译必备**：
  - **Microsoft Edge WebView2 Runtime**
  - **Visual Studio 2022 C++ Build Tools**（勾选「使用 C++ 的桌面开发」，含 MSVC v143、Windows SDK 与 CMake）
  - **Strawberry Perl** 与 **NASM**（因 `rusqlite` 开启了 `bundled-sqlcipher-vendored-openssl`，从源码编译 OpenSSL / SQLCipher 必需）
- **macOS 编译必备**：Xcode Command Line Tools（`xcode-select --install`）

### 常用命令

```bash
# 安装前端依赖
pnpm install

# 启动桌面端开发模式（热重载）
pnpm tauri dev

# 前端构建与单元测试
pnpm build && pnpm test

# Rust 单元测试与集成测试
cd src-tauri && cargo test

# 构建正式安装包（Windows .exe/.msi 或 macOS .dmg/.app）
pnpm tauri build
```

> **提示**：Windows 上首次冷编译 `src-tauri` 需要从 C 源码编译 OpenSSL 与 SQLCipher（约 10 分钟），后续保留 `target/` 缓存时的增量编译仅需约 30 秒；也可直接通过推送 `v*` 标签由 GitHub Actions 自动完成 Windows / macOS 双端测试与签名打包。
