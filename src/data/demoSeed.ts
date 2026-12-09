import type {
  AccountSummary,
  FolderSummary,
  MessageDetail,
  MessageCategory,
  ProviderPreset,
} from '../types/mail';

export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    provider: 'gmail',
    label: 'Gmail (Google)',
    imapHost: 'imap.gmail.com',
    imapPort: 993,
    smtpHost: 'smtp.gmail.com',
    smtpPort: 587,
    authType: 'oauth2',
    autoAppendSent: false,
    recommendProxy: true,
    note: '使用本地回环 OAuth 2.0 + PKCE + XOAUTH2，国内网络建议配置 SOCKS5/HTTP 独立代理。',
  },
  {
    provider: 'icloud',
    label: 'iCloud Mail',
    imapHost: 'imap.mail.me.com',
    imapPort: 993,
    smtpHost: 'smtp.mail.me.com',
    smtpPort: 587,
    authType: 'app_password',
    autoAppendSent: false,
    recommendProxy: false,
    note: '需在 appleid.apple.com 生成「App 专用密码」登录，服务端自动归档已发送邮件。',
  },
  {
    provider: 'netease163',
    label: '163 网易邮箱',
    imapHost: 'imap.163.com',
    imapPort: 993,
    smtpHost: 'smtp.163.com',
    smtpPort: 465,
    authType: 'app_password',
    autoAppendSent: true,
    recommendProxy: false,
    note: '请使用邮箱安全中心客户端授权码；客户端登录时将自动发送 RFC 2971 IMAP ID 握手包。',
  },
  {
    provider: 'qq',
    label: 'QQ 邮箱',
    imapHost: 'imap.qq.com',
    imapPort: 993,
    smtpHost: 'smtp.qq.com',
    smtpPort: 465,
    authType: 'app_password',
    autoAppendSent: true,
    recommendProxy: false,
    note: '请在 QQ 邮箱「设置 → 账户 → POP3/IMAP/SMTP」开启服务并填入 16 位授权码。',
  },
  {
    provider: 'custom',
    label: '自定义 IMAP / SMTP',
    imapHost: '',
    imapPort: 993,
    smtpHost: '',
    smtpPort: 465,
    authType: 'app_password',
    autoAppendSent: true,
    recommendProxy: false,
    note: '适用于企业邮箱或自建邮局，支持手动覆盖 TLS 端口与代理配置。',
  },
];

const nowSec = Math.floor(Date.now() / 1000);

export function createDemoAccounts(): AccountSummary[] {
  return [
    {
      id: 'acc-gmail-work',
      displayName: 'Work Mail (Demo)',
      email: 'work.demo@example.com',
      provider: 'gmail',
      authType: 'oauth2',
      imapHost: 'imap.gmail.com',
      imapPort: 993,
      smtpHost: 'smtp.gmail.com',
      smtpPort: 587,
      proxyUrl: 'socks5://127.0.0.1:7890',
      autoAppendSent: false,
      signature: 'Best regards,\nWork Demo · Product Engineering',
      colorHex: '#3b82f6',
      syncStatus: 'online',
      lastSyncAt: nowSec - 45,
      unreadCount: 3,
      statusDetail: 'IMAP IDLE 已保活 · 代理 socks5://127.0.0.1:7890',
    },
    {
      id: 'acc-icloud-personal',
      displayName: 'Personal Cloud (Demo)',
      email: 'personal.demo@example.com',
      provider: 'icloud',
      authType: 'app_password',
      imapHost: 'imap.mail.me.com',
      imapPort: 993,
      smtpHost: 'smtp.mail.me.com',
      smtpPort: 587,
      proxyUrl: null,
      autoAppendSent: false,
      signature: 'Sent from openMail\nhttps://example.com',
      colorHex: '#007aff',
      syncStatus: 'online',
      lastSyncAt: nowSec - 120,
      unreadCount: 1,
      statusDetail: 'IMAP IDLE 已保活 · 直连',
    },
    {
      id: 'acc-163-dev',
      displayName: '网易开发示例 (Demo)',
      email: 'dev.demo@example.com',
      provider: 'netease163',
      authType: 'app_password',
      imapHost: 'imap.163.com',
      imapPort: 993,
      smtpHost: 'smtp.163.com',
      smtpPort: 465,
      proxyUrl: null,
      autoAppendSent: true,
      signature: '此致\n敬礼\nDev Demo (163 联络示例)',
      colorHex: '#e11d48',
      syncStatus: 'online',
      lastSyncAt: nowSec - 30,
      unreadCount: 2,
      statusDetail: '已通过 IMAP ID 握手 · 直连',
    },
    {
      id: 'acc-qq-finance',
      displayName: '账单与发票示例 (Demo)',
      email: 'billing.demo@example.com',
      provider: 'qq',
      authType: 'app_password',
      imapHost: 'imap.qq.com',
      imapPort: 993,
      smtpHost: 'smtp.qq.com',
      smtpPort: 465,
      proxyUrl: null,
      autoAppendSent: true,
      signature: '——\n财务与发票归档示例邮箱',
      colorHex: '#10b981',
      syncStatus: 'syncing',
      lastSyncAt: nowSec - 15,
      unreadCount: 2,
      statusDetail: '正在增量同步 INBOX...',
    },
    {
      id: 'acc-gmail-oss',
      displayName: 'OpenMail Maintainer',
      email: 'maintainer.demo@example.com',
      provider: 'gmail',
      authType: 'oauth2',
      imapHost: 'imap.gmail.com',
      imapPort: 993,
      smtpHost: 'smtp.gmail.com',
      smtpPort: 587,
      proxyUrl: 'socks5://127.0.0.1:7890',
      autoAppendSent: false,
      signature: 'Cheers,\nOpenMail Maintainer Team',
      colorHex: '#8b5cf6',
      syncStatus: 'online',
      lastSyncAt: nowSec - 90,
      unreadCount: 1,
      statusDetail: 'OAuth2 PKCE 静默续期有效',
    },
    {
      id: 'acc-163-studio',
      displayName: '设计工作室商务 (Demo)',
      email: 'studio.demo@example.com',
      provider: 'netease163',
      authType: 'app_password',
      imapHost: 'imap.163.com',
      imapPort: 993,
      smtpHost: 'smtp.163.com',
      smtpPort: 465,
      proxyUrl: null,
      autoAppendSent: true,
      signature: 'openMail Design Studio\n商务合作 & 品牌视觉',
      colorHex: '#f59e0b',
      syncStatus: 'reconnecting',
      lastSyncAt: nowSec - 420,
      unreadCount: 0,
      statusDetail: '网络波动，指数退避重连中 (4s)... 凭据已安全保留',
    },
  ];
}

export function createDemoFolders(accounts: AccountSummary[]): FolderSummary[] {
  const roles: Array<{ role: FolderSummary['role']; remote: string; display: string }> = [
    { role: 'inbox', remote: 'INBOX', display: '收件箱' },
    { role: 'sent', remote: 'Sent', display: '已发送' },
    { role: 'drafts', remote: 'Drafts', display: '草稿箱' },
    { role: 'archive', remote: 'Archive', display: '归档' },
    { role: 'junk', remote: 'Junk', display: '垃圾邮件' },
    { role: 'trash', remote: 'Trash', display: '废纸篓' },
  ];

  const folders: FolderSummary[] = [];
  for (const acc of accounts) {
    for (const r of roles) {
      folders.push({
        id: `${acc.id}:${r.role}`,
        accountId: acc.id,
        remoteName: r.remote,
        displayName: r.display,
        role: r.role,
        unreadCount: r.role === 'inbox' ? acc.unreadCount : 0,
      });
    }
  }
  return folders;
}

export function createDemoMessages(): MessageDetail[] {
  const makeMsg = (
    id: string,
    accountId: string,
    category: MessageCategory,
    senderName: string,
    senderEmail: string,
    subject: string,
    snippet: string,
    bodyHtml: string,
    bodyText: string,
    minsAgo: number,
    opts?: {
      folderRole?: MessageDetail['folderRole'];
      unread?: boolean;
      flagged?: boolean;
      attachments?: MessageDetail['attachments'];
    },
  ): MessageDetail => {
    const attachments = opts?.attachments ?? [];
    return {
      id,
      accountId,
      folderRole: opts?.folderRole ?? 'inbox',
      uid: 1000 + minsAgo,
      messageId: `<${id}@openmail.demo>`,
      threadId: `thread-${id}`,
      category,
      senderName,
      senderEmail,
      recipients: [{ name: 'Work Demo', email: 'work.demo@example.com' }],
      subject,
      snippet,
      bodyText,
      bodyHtml,
      receivedAt: nowSec - minsAgo * 60,
      isUnread: opts?.unread ?? false,
      isFlagged: opts?.flagged ?? false,
      hasAttachments: attachments.length > 0,
      attachments,
    };
  };

  return [
    makeMsg(
      'msg-1',
      'acc-gmail-work',
      'primary',
      'Linus Chen',
      'linus.chen@acme.io',
      'Q4 openMail 桌面端多账号同步架构评审纪要',
      '附件包含最新的 Rust IMAP IDLE 心跳时序图与 SQLCipher 密钥派生说明，请在周五前确认。',
      `
        <div style="font-family: -apple-system, sans-serif; line-height: 1.7; color: #1f2937;">
          <p>Hi，</p>
          <p>今天的桌面端架构评审已整理完成，重点确认了以下三项硬指标：</p>
          <ul>
            <li><strong>凭据永不自动清除</strong>：断网与 OAuth 5xx 统一走指数退避重连，仅服务端明确返回 <code>invalid_grant</code> 才标记授权失效。</li>
            <li><strong>三层加密隔离</strong>：凭证存 DPAPI / Keychain，<code>mail.db</code> 使用 SQLCipher，HTML 正文与图片缓存使用 HKDF 派生密钥做 AEAD 落盘加密。</li>
            <li><strong>跨账号发信快捷键</strong>：写信窗口支持 <code>Alt+1~9</code> 切号，同时联动对应账号签名档与 <code>auto_append_sent</code> 补写策略。</li>
          </ul>
          <p>附件是我导出的 PDF 架构图与接口清单，请查收！</p>
          <p style="color:#6b7280;margin-top:20px;">—— Linus Chen</p>
        </div>
      `,
      'openMail 桌面端架构评审已整理完成，重点确认凭据永不自动清除、三层加密隔离与 Alt+1~9 跨账号切号发信。',
      12,
      {
        unread: true,
        flagged: true,
        attachments: [
          {
            id: 'att-1',
            messageId: 'msg-1',
            accountId: 'acc-gmail-work',
            partId: '2',
            filename: 'openMail_Sync_Architecture_v2.pdf',
            mimeType: 'application/pdf',
            sizeBytes: 1482900,
            contentId: null,
            isInline: false,
            isCached: true,
          },
          {
            id: 'att-2',
            messageId: 'msg-1',
            accountId: 'acc-gmail-work',
            partId: '3',
            filename: 'ipc-contract.json',
            mimeType: 'application/json',
            sizeBytes: 24576,
            contentId: null,
            isInline: false,
            isCached: false,
          },
        ],
      },
    ),
    makeMsg(
      'msg-2',
      'acc-qq-finance',
      'transactions',
      '阿里云电子发票平台',
      'billing@notice.aliyun.com',
      '【电子发票】您有一张人民币 ¥1,280.00 的增值税电子普通发票已开具',
      '订单号 2026120900812 对应的云服务器续费发票已开具完成，点击查看明细。',
      `
        <div style="font-family: -apple-system, sans-serif; line-height: 1.65;">
          <h3 style="margin:0 0 12px;">电子发票开具通知</h3>
          <p>尊敬的客户，您申请的电子发票已完成开具：</p>
          <table style="border-collapse:collapse;width:100%;max-width:520px;margin:12px 0;font-size:13px;">
            <tr><td style="padding:8px;border:1px solid #e5e7eb;background:#f9fafb;">发票金额</td><td style="padding:8px;border:1px solid #e5e7eb;"><strong>¥1,280.00</strong></td></tr>
            <tr><td style="padding:8px;border:1px solid #e5e7eb;background:#f9fafb;">销售方</td><td style="padding:8px;border:1px solid #e5e7eb;">阿里云计算有限公司</td></tr>
            <tr><td style="padding:8px;border:1px solid #e5e7eb;background:#f9fafb;">订单编号</td><td style="padding:8px;border:1px solid #e5e7eb;">2026120900812</td></tr>
          </table>
          <img src="https://tracker.aliyun-demo.invalid/open-pixel.gif?id=99182" width="1" height="1" alt="" />
          <p style="font-size:12px;color:#6b7280;">注：此邮件包含 1x1 远程追踪像素，默认已被 openMail 本地隐私代理拦截。</p>
        </div>
      `,
      '订单号 2026120900812 对应的电子发票人民币 ¥1,280.00 已开具完成。',
      28,
      {
        unread: true,
        attachments: [
          {
            id: 'att-3',
            messageId: 'msg-2',
            accountId: 'acc-qq-finance',
            partId: '2',
            filename: '发票_2026120900812.pdf',
            mimeType: 'application/pdf',
            sizeBytes: 312400,
            contentId: null,
            isInline: false,
            isCached: false,
          },
        ],
      },
    ),
    makeMsg(
      'msg-3',
      'acc-163-dev',
      'updates',
      'GitHub',
      'notifications@github.com',
      '[tauri-apps/tauri] Release v2.13.0: Improved WebView2 custom protocol handling',
      'Release v2.13.0 includes fixes for Windows 11 Mica backdrop and custom URI scheme headers.',
      `
        <div style="font-family: -apple-system, sans-serif; line-height: 1.6;">
          <p><strong>tauri-apps/tauri</strong> published a new release:</p>
          <blockquote style="border-left:3px solid #3b82f6;padding-left:12px;margin:12px 0;color:#4b5563;">
            v2.13.0 — Improved WebView2 custom URI scheme handling and Window Vibrancy stability on Windows 11 24H2.
          </blockquote>
          <p>Click "Load via Local Proxy" above if you want to fetch the release badge below safely without leaking Referer/Cookies:</p>
          <img src="https://avatars.githubusercontent.com/u/54536011?s=96&v=4" width="64" height="64" style="border-radius:12px;" alt="Tauri Logo" />
        </div>
      `,
      'tauri-apps/tauri published v2.13.0 with WebView2 custom URI scheme and Win11 Mica improvements.',
      47,
      { unread: true },
    ),
    makeMsg(
      'msg-4',
      'acc-icloud-personal',
      'primary',
      'Sarah Wu',
      'sarah.wu@me.com',
      '周末杭州西溪湿地徒步与晚饭时间确认',
      '周六上午 9:30 在西溪湿地北门集合，午饭我订了附近的杭帮菜，记得带相机！',
      `
        <div style="font-family: -apple-system, sans-serif; line-height: 1.7;">
          <p>哈喽！</p>
          <p>这周六天气预报晴转多云，温度 14°C，很适合去西溪湿地走一圈。</p>
          <p>我暂时约了上午 <strong>9:30 在北门停车场入口</strong> 集合，中午 12:30 吃杭帮菜。如果时间合适请回复我一下人数～</p>
        </div>
      `,
      '周六上午 9:30 在西溪湿地北门集合，午饭订了附近的杭帮菜。',
      95,
      { unread: true, flagged: true },
    ),
    makeMsg(
      'msg-5',
      'acc-gmail-work',
      'promotions',
      'Figma Design',
      'newsletter@figma.com',
      'What’s new in Figma: Auto Layout Grids & Multi-brand Tokens',
      'Discover faster design-to-code workflows and 30% annual team upgrade offer.',
      `
        <div style="font-family: -apple-system, sans-serif; line-height: 1.6;">
          <h3>Auto Layout Grids & Multi-brand Tokens</h3>
          <p>Explore the latest Figma release designed to keep multi-platform component libraries synchronized.</p>
          <img src="https://cdn.example-marketing.invalid/hero-banner.png" width="520" height="180" alt="Figma Banner" />
          <img src="https://pixel.example-marketing.invalid/track.png" width="1" height="1" alt="" />
          <p style="font-size:12px;color:#9ca3af;">Unsubscribe anytime via List-Unsubscribe header.</p>
        </div>
      `,
      'Explore the latest Figma release with Auto Layout Grids and Multi-brand Tokens.',
      160,
      { unread: true },
    ),
    makeMsg(
      'msg-6',
      'acc-gmail-oss',
      'updates',
      'Cloudflare Security',
      'no-reply@cloudflare.com',
      'Security Alert: New API token scoped for openmail-releases',
      'An API token with Read-only Releases permission was generated from macOS.',
      `
        <div style="font-family: -apple-system, sans-serif; line-height: 1.65;">
          <p>Hello Maintainer,</p>
          <p>A scoped API token <code>openmail-ci-release</code> was created on 2026-12-09 at 08:15 UTC+8.</p>
          <p>If this was you, no further action is needed.</p>
        </div>
      `,
      'A scoped API token openmail-ci-release was created on 2026-12-09.',
      220,
      { unread: true },
    ),
    makeMsg(
      'msg-7',
      'acc-163-dev',
      'transactions',
      '顺丰速运',
      'service@sf-express.com',
      '顺丰快件已签收提醒（运单号 SF149820118923）',
      '您的快件已由前台代收，如有疑问请联系派送员。',
      `
        <div style="font-family: -apple-system, sans-serif; line-height: 1.65;">
          <p>尊敬的客户：</p>
          <p>您的顺丰快递（运单号：<strong>SF149820118923</strong>）已于今日 10:12 完成派送签收。</p>
        </div>
      `,
      '顺丰快递 SF149820118923 已签收。',
      310,
      { unread: true },
    ),
    makeMsg(
      'msg-8',
      'acc-qq-finance',
      'promotions',
      'Apple Store 教育优惠',
      'store_news@insideapple.apple.com',
      'MacBook Pro 与 Studio Display 冬季创作套装限时礼遇',
      '了解搭载 M 系列芯片的桌面工作站配置建议与分期免息方案。',
      `
        <div style="font-family: -apple-system, sans-serif; line-height: 1.65;">
          <p>欢迎探索新一代 Mac Studio 与 Studio Display 桌面创作组合。</p>
          <p>支持 24 期免息分期，限时赠送 AppleCare+ 折扣。</p>
        </div>
      `,
      '欢迎探索新一代 Mac Studio 与 Studio Display 桌面创作组合。',
      540,
      { unread: true },
    ),
    makeMsg(
      'msg-9',
      'acc-gmail-work',
      'primary',
      'Work Demo',
      'work.demo@example.com',
      'Re: Win11 Mica 材质与三栏拖拽分割线交互规范确认',
      '已确认三栏拖拽宽度写入本地配置持久化，重启主窗口后立即恢复上次比例。',
      `
        <div style="font-family: -apple-system, sans-serif; line-height: 1.65;">
          <p>已确认：左侧栏默认 240px（范围 180px~340px），中栏默认 340px（范围 260px~520px），拖拽释放后自动持久化。</p>
        </div>
      `,
      '已确认三栏拖拽宽度持久化规范。',
      700,
      { folderRole: 'sent', unread: false },
    ),
    makeMsg(
      'msg-10',
      'acc-163-studio',
      'primary',
      '周敏 · 品牌部',
      'zhoumin@partner-brand.cn',
      '下周三客户端暗黑模式图标走查会议议程',
      '麻烦提前导出暗黑模式下 16px / 32px 托盘图标两套 PNG 供大家对比。',
      `
        <div style="font-family: -apple-system, sans-serif; line-height: 1.65;">
          <p>Hi，下周三下午两点走查 Windows 11 系统托盘和毛玻璃侧边栏在深色主题下的对比度，请提前准备好测试包。</p>
        </div>
      `,
      '下周三下午两点走查 Windows 11 系统托盘和毛玻璃侧边栏深色主题对比度。',
      1100,
      { unread: false },
    ),
  ];
}
