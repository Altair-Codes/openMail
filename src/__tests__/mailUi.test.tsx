import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../App';
import { ComposeWindow } from '../components/compose/ComposeWindow';
import { TitleBar } from '../components/layout/TitleBar';
import { MessageListPane } from '../components/list/MessageListPane';
import { AccountWizardModal } from '../components/modals/AccountWizardModal';
import { AiDigestModal } from '../components/modals/AiDigestModal';
import { SettingsModal } from '../components/modals/SettingsModal';
import { MessageReaderPane } from '../components/reader/MessageReaderPane';
import { AccountSidebar } from '../components/sidebar/AccountSidebar';
import { AiDigestWorkspace } from '../components/digest/AiDigestWorkspace';
import { OutboxWorkspace } from '../components/outbox/OutboxWorkspace';
import { mailApi } from '../services/mailApi';
import { useMailStore } from '../stores/useMailStore';
import * as accountDiagnostics from '../utils/accountDiagnostics';
import {
  buildMailImgProxyUrl,
  prepareMailHtmlForIframe,
} from '../utils/sanitizeMailHtml';
import { transitionThemeWithErosion } from '../utils/themeTransition';

const eventMockState = vi.hoisted(() => ({
  listeners: new Map<string, Set<(ev: { payload: unknown }) => void>>(),
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async (eventName: string, handler: (ev: { payload: unknown }) => void) => {
    let set = eventMockState.listeners.get(eventName);
    if (!set) {
      set = new Set();
      eventMockState.listeners.set(eventName, set);
    }
    set.add(handler);
    return () => {
      set?.delete(handler);
    };
  }),
}));

describe('openMail Milestone 1 & Privacy Sanitizer', () => {
  beforeEach(() => {
    localStorage.clear();
    mailApi.resetDemoSandbox();
    useMailStore.setState({
      initialized: false,
      accounts: [],
      folders: [],
      messages: [],
      selectedAccountId: null,
      selectedFolderRole: 'inbox',
      selectedCategory: 'all',
      selectedMessageId: null,
      selectedMessageDetail: null,
      searchKeyword: '',
      searchResults: null,
      syncing: false,
      syncingAccountId: null,
      activeView: 'mail',
      aiDigestHistory: [],
      selectedDigestId: null,
      aiDigestJob: null,
      aiDigestLastReport: null,
      aiDigestLastError: null,
      updateStatus: 'idle',
      availableUpdate: null,
      updateError: null,
    });
  });

  it('persists clamped three-pane widths across store updates', () => {
    const store = useMailStore.getState();
    store.setPaneWidths(280, 420);
    expect(useMailStore.getState().settings.sidebarWidth).toBe(280);
    expect(useMailStore.getState().settings.listWidth).toBe(420);

    // Clamp extreme bounds
    store.setPaneWidths(99, 999);
    expect(useMailStore.getState().settings.sidebarWidth).toBe(180);
    expect(useMailStore.getState().settings.listWidth).toBe(520);

    // Verify localStorage persistence
    const raw = JSON.parse(localStorage.getItem('openmail.settings.v1') || '{}');
    expect(raw.sidebarWidth).toBe(180);
    expect(raw.listWidth).toBe(520);
  });

  it('starts in clean zero-account onboarding mode by default without preset personal accounts', async () => {
    await useMailStore.getState().init();
    const state = useMailStore.getState();
    expect(state.settings.demoMode).toBe(false);
    expect(state.accounts).toHaveLength(0);
    expect(state.messages).toHaveLength(0);
  });

  it('loads 6 anonymous demo accounts when user explicitly enables Demo Sandbox', async () => {
    await useMailStore.getState().init();
    await useMailStore.getState().setDemoMode(true);
    const state = useMailStore.getState();
    expect(state.accounts).toHaveLength(6);
    expect(state.messages.length).toBeGreaterThan(0);

    await state.setCategory('transactions');
    expect(
      useMailStore.getState().messages.every((m) => m.category === 'transactions'),
    ).toBe(true);

    await state.selectScope('acc-163-dev', 'inbox');
    await state.setCategory('all');
    expect(
      useMailStore.getState().messages.every((m) => m.accountId === 'acc-163-dev'),
    ).toBe(true);
  });

  it('switches sender account & signature via Alt+1..9 in ComposeWindow', async () => {
    await useMailStore.getState().updateSettings({ demoMode: true });
    render(<ComposeWindow />);
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '发件账号' })).toBeEnabled();
      expect((screen.getByLabelText('签名档') as HTMLTextAreaElement).value).toContain(
        'Work Demo',
      );
    });

    // Press Alt+3 (switches to 3rd demo account)
    fireEvent.keyDown(window, { altKey: true, code: 'Digit3', key: '3' });
    await waitFor(() => {
      expect((screen.getByLabelText('签名档') as HTMLTextAreaElement).value).toContain(
        'Dev Demo',
      );
    });
  });

  it('blocks remote images and 1x1 tracking pixels by default, then rewrites to mail-img:// on allow', () => {
    const html = `
      <div>
        <script>alert("xss")</script>
        <img src="https://tracker.test/open.gif" width="1" height="1" />
        <img src="https://cdn.test/photo.jpg" width="400" height="200" alt="Photo" />
      </div>
    `;
    const blocked = prepareMailHtmlForIframe({
      rawHtml: html,
      plainTextFallback: '',
      accountId: 'acc-gmail-work',
      allowRemoteImages: false,
      darkMode: false,
      demoMode: false,
    });

    expect(blocked.blockedTrackerCount).toBe(1);
    expect(blocked.blockedRemoteCount).toBe(1);
    expect(blocked.srcDoc).not.toContain('alert("xss")');
    expect(blocked.srcDoc).not.toContain('https://cdn.test/photo.jpg');
    expect(blocked.srcDoc).not.toContain('https://tracker.test/open.gif');

    const allowed = prepareMailHtmlForIframe({
      rawHtml: html,
      plainTextFallback: '',
      accountId: 'acc-gmail-work',
      allowRemoteImages: true,
      darkMode: false,
      demoMode: false,
    });

    const expectedProxy = buildMailImgProxyUrl('https://cdn.test/photo.jpg', 'acc-gmail-work');
    const parsedAllowed = new DOMParser().parseFromString(allowed.srcDoc, 'text/html');
    const imgs = Array.from(parsedAllowed.querySelectorAll('img'));
    expect(imgs.some((img) => img.getAttribute('src') === expectedProxy)).toBe(true);
    // 1x1 tracking pixels stay blocked even after loading visible images
    expect(allowed.srcDoc).not.toContain('https://tracker.test/open.gif');
  });

  it('renders single unified onboarding card in App when zero accounts exist', async () => {
    render(<App />);
    await waitFor(() => {
      expect(screen.getAllByText('欢迎使用 openMail')).toHaveLength(1);
    });
    expect(screen.queryByText('全部')).not.toBeInTheDocument();
  });

  it('persists account & category drag order and updates Alt+1..9 compose mapping', async () => {
    await useMailStore.getState().init();
    await useMailStore.getState().setDemoMode(true);

    const ids = useMailStore.getState().accounts.map((a) => a.id);
    const rotated = [ids[2], ids[0], ids[1], ...ids.slice(3)];
    await useMailStore.getState().reorderAccounts(rotated);
    expect(useMailStore.getState().accounts[0].id).toBe(ids[2]);

    await useMailStore
      .getState()
      .reorderCategories(['promotions', 'updates', 'transactions', 'primary']);
    expect(useMailStore.getState().settings.categoryOrder).toEqual([
      'promotions',
      'updates',
      'transactions',
      'primary',
    ]);

    render(<ComposeWindow />);
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '发件账号' })).toBeEnabled();
      expect((screen.getByLabelText('签名档') as HTMLTextAreaElement).value).toContain(
        'Dev Demo',
      );
    });
    fireEvent.keyDown(window, { altKey: true, code: 'Digit2', key: '2' });
    await waitFor(() => {
      expect((screen.getByLabelText('签名档') as HTMLTextAreaElement).value).toContain(
        'Work Demo',
      );
    });
    fireEvent.keyDown(window, { altKey: true, code: 'Digit1', key: '1' });
    await waitFor(() => {
      expect((screen.getByLabelText('签名档') as HTMLTextAreaElement).value).toContain(
        'Dev Demo',
      );
    });
  });

  it('applies bidirectional elliptical erosion direction attributes on Light/Dark switches', () => {
    document.documentElement.classList.remove('dark');
    transitionThemeWithErosion('dark', (t) => {
      document.documentElement.classList.toggle('dark', t === 'dark');
    });
    expect(document.documentElement.getAttribute('data-theme-dir')).toBe('to-dark');
    expect(document.querySelector('.openmail-theme-veil--to-dark')).toBeInTheDocument();

    transitionThemeWithErosion('light', (t) => {
      document.documentElement.classList.toggle('dark', t === 'dark');
    });
    expect(document.documentElement.getAttribute('data-theme-dir')).toBe('to-light');
    expect(document.querySelector('.openmail-theme-veil--to-light')).toBeInTheDocument();
  });

  it('supports inline Gmail OAuth Client configuration and 16-char App Password fallback in AccountWizardModal', async () => {
    await useMailStore.getState().init();
    render(<AccountWizardModal open onClose={() => {}} />);

    fireEvent.click(screen.getByRole('button', { name: 'Gmail' }));
    expect(screen.getByText('当前构建未内置 Google OAuth Client ID')).toBeInTheDocument();

    const clientIdInput = screen.getByPlaceholderText('xxxxx.apps.googleusercontent.com');
    fireEvent.change(clientIdInput, {
      target: { value: 'demo-desktop-123456.apps.googleusercontent.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: '仅保存至钥匙串' }));

    await waitFor(() => {
      expect(useMailStore.getState().settings.gmailClientIdConfigured).toBe(true);
      expect(screen.getByText(/本地回环 OAuth 2\.0 已就绪/)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Google 应用专用密码 (16位)' }));
    expect(
      screen.getByPlaceholderText('输入 Google 账号生成的 16 位应用专用密码'),
    ).toBeInTheDocument();
  });

  it('renders offline status pill and heartbeat summary in AccountSidebar', () => {
    useMailStore.setState({
      accounts: [
        {
          id: 'acc-g1',
          displayName: 'Google Main',
          email: 'user1@example.com',
          provider: 'gmail',
          authType: 'oauth2',
          imapHost: 'imap.gmail.com',
          imapPort: 993,
          smtpHost: 'smtp.gmail.com',
          smtpPort: 587,
          proxyUrl: null,
          autoAppendSent: false,
          signature: 'Sent from openMail',
          colorHex: '#4285f4',
          syncStatus: 'offline',
          lastSyncAt: null,
          statusDetail: '离线 · 心跳每 15s 检测恢复',
          unreadCount: 0,
        },
        {
          id: 'acc-n1',
          displayName: 'NetEase',
          email: 'user2@example.com',
          provider: 'netease163',
          authType: 'app_password',
          imapHost: 'imap.163.com',
          imapPort: 993,
          smtpHost: 'smtp.163.com',
          smtpPort: 465,
          proxyUrl: null,
          autoAppendSent: true,
          signature: 'Sent from openMail',
          colorHex: '#e11d48',
          syncStatus: 'online',
          lastSyncAt: 1700000000,
          statusDetail: 'IMAP IDLE 已保活',
          unreadCount: 0,
        },
      ],
    });

    render(
      <AccountSidebar
        width={260}
        onOpenAddAccount={() => {}}
        onSelectAccountSettings={() => {}}
      />,
    );

    expect(screen.getByText('离线')).toBeInTheDocument();
    expect(screen.getByText('在线 1/2 · 1 离线(心跳)')).toBeInTheDocument();
  });

  it('marks all unread messages in current scope as read via MessageListPane button', async () => {
    await useMailStore.getState().init();
    await useMailStore.getState().setDemoMode(true);

    expect(useMailStore.getState().messages.some((m) => m.isUnread)).toBe(true);

    render(<MessageListPane width={376} />);

    const markAllBtn = screen.getByRole('button', { name: '全部已读' });
    expect(markAllBtn).toBeEnabled();

    fireEvent.click(markAllBtn);

    await waitFor(() => {
      expect(useMailStore.getState().messages.every((m) => !m.isUnread)).toBe(true);
      expect(markAllBtn).toBeDisabled();
    });
    expect(useMailStore.getState().toast).toMatch(/已将 \d+ 封邮件标为已读/);
  });

  it('renders inline SVG placeholders instead of broken images when blocked, and supports protocol-relative & browser demo URLs', () => {
    const html = `
      <div>
        <img src="//cdn.test/banner.png" width="480" height="160" alt="Banner" />
        <img src="https://avatars.githubusercontent.com/u/54536011?s=96&v=4" alt="Avatar" />
      </div>
    `;
    const blocked = prepareMailHtmlForIframe({
      rawHtml: html,
      plainTextFallback: '',
      accountId: 'acc-1',
      allowRemoteImages: false,
      darkMode: true,
      demoMode: false,
    });
    expect(blocked.blockedRemoteCount).toBe(2);
    const blockedDoc = new DOMParser().parseFromString(blocked.srcDoc, 'text/html');
    const blockedImgs = Array.from(blockedDoc.querySelectorAll('img'));
    expect(blockedImgs).toHaveLength(2);
    for (const img of blockedImgs) {
      expect(img.getAttribute('src')).toMatch(/^data:image\/svg\+xml;charset=utf-8,/);
      expect(img.hasAttribute('width')).toBe(false);
      expect(img.hasAttribute('height')).toBe(false);
    }

    const desktopAllowed = prepareMailHtmlForIframe({
      rawHtml: html,
      plainTextFallback: '',
      accountId: 'acc-1',
      allowRemoteImages: true,
      darkMode: true,
      demoMode: false,
    });
    expect(desktopAllowed.srcDoc).toContain(
      encodeURIComponent('https://cdn.test/banner.png'),
    );

    const browserDemoAllowed = prepareMailHtmlForIframe({
      rawHtml: html,
      plainTextFallback: '',
      accountId: 'acc-1',
      allowRemoteImages: true,
      darkMode: false,
      demoMode: true,
    });
    const demoDoc = new DOMParser().parseFromString(browserDemoAllowed.srcDoc, 'text/html');
    const demoImgs = Array.from(demoDoc.querySelectorAll('img'));
    expect(demoImgs[1].getAttribute('src')).toBe(
      'https://avatars.githubusercontent.com/u/54536011?s=96&v=4',
    );
    expect(demoImgs[1].getAttribute('referrerpolicy')).toBe('no-referrer');
  });

  it('clears previous inputs when switching providers or reopening AccountWizardModal and avoids dead default 7890 proxy', () => {
    const { rerender } = render(<AccountWizardModal open onClose={() => {}} />);

    const nameInput = screen.getByPlaceholderText('例如：网易主号') as HTMLInputElement;
    const emailInput = screen.getByPlaceholderText('name@163.com') as HTMLInputElement;
    const pwdInput = screen.getByPlaceholderText(
      '输入 16 位授权码或 Apple 应用专用密码',
    ) as HTMLInputElement;

    fireEvent.change(nameInput, { target: { value: '我的163邮箱' } });
    fireEvent.change(emailInput, { target: { value: '13069567633@163.com' } });
    fireEvent.change(pwdInput, { target: { value: 'AUTH_CODE_123456' } });

    // Switch to Gmail -> proxy should stay empty, and switching to App Password mode should be clean
    fireEvent.click(screen.getByRole('button', { name: 'Gmail' }));
    const oauthProxyInput = screen.getByPlaceholderText(
      '留空自动（Gmail 优先系统代理），或 127.0.0.1:端口',
    ) as HTMLInputElement;
    expect(oauthProxyInput.value).toBe('');

    fireEvent.click(screen.getByRole('button', { name: 'Google 应用专用密码 (16位)' }));
    expect((screen.getByPlaceholderText('例如：网易主号') as HTMLInputElement).value).toBe('');
    expect((screen.getByPlaceholderText('name@gmail.com') as HTMLInputElement).value).toBe('');
    expect(
      (screen.getByPlaceholderText('输入 Google 账号生成的 16 位应用专用密码') as HTMLInputElement)
        .value,
    ).toBe('');

    // Reopen modal -> everything resets cleanly back to empty
    fireEvent.change(screen.getByPlaceholderText('name@gmail.com'), {
      target: { value: 'stale@gmail.com' },
    });
    rerender(<AccountWizardModal open={false} onClose={() => {}} />);
    rerender(<AccountWizardModal open onClose={() => {}} />);
    expect((screen.getByPlaceholderText('例如：网易主号') as HTMLInputElement).value).toBe('');
    expect((screen.getByPlaceholderText('name@163.com') as HTMLInputElement).value).toBe('');
  });

  it('supports right-click context menu and diagnosis banner for offline accounts', () => {
    const onSelectSettings = vi.fn();
    useMailStore.setState({
      selectedAccountId: 'acc-g1',
      accounts: [
        {
          id: 'acc-g1',
          displayName: 'Google Main',
          email: 'user1@gmail.com',
          provider: 'gmail',
          authType: 'app_password',
          imapHost: 'imap.gmail.com',
          imapPort: 993,
          smtpHost: 'smtp.gmail.com',
          smtpPort: 587,
          proxyUrl: 'socks5://127.0.0.1:7890',
          autoAppendSent: false,
          signature: 'Sent from openMail',
          colorHex: '#4285f4',
          syncStatus: 'offline',
          lastSyncAt: null,
          statusDetail:
            '【代理端口未开启】无法连接配置的代理 socks5://127.0.0.1:7890（每 15s 心跳检测恢复 · 原始错误：Connection refused）',
          unreadCount: 0,
        },
      ],
    });

    render(
      <div className="flex">
        <AccountSidebar
          width={260}
          onOpenAddAccount={() => {}}
          onSelectAccountSettings={onSelectSettings}
        />
        <MessageListPane width={376} onOpenAccountSettings={onSelectSettings} />
      </div>,
    );

    expect(screen.getByText('代理端口未开启 · 点击核对')).toBeInTheDocument();
    expect(screen.getByText('代理端口未开启')).toBeInTheDocument();

    fireEvent.contextMenu(screen.getByText('user1@gmail.com'));
    expect(screen.getByRole('menu')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('menuitem', { name: '一键连通性体检' }));
    expect(onSelectSettings).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'acc-g1' }),
      { autoRunTest: true },
    );
  });

  it('edits full account settings in SettingsModal without losing draft on background refresh and uses zero-width splitters in App', async () => {
    await useMailStore.getState().init();
    await useMailStore.getState().setDemoMode(true);

    const target = useMailStore.getState().accounts[0];
    render(<SettingsModal open initialAccount={target} onClose={() => {}} />);

    const displayNameInput = screen.getByDisplayValue(target.displayName) as HTMLInputElement;
    fireEvent.change(displayNameInput, { target: { value: 'Edited Work Account' } });

    // Simulate background status refresh updating store.accounts -> draft must stay intact
    useMailStore.setState((s) => ({
      accounts: s.accounts.map((a) =>
        a.id === target.id ? { ...a, statusDetail: '心跳刷新' } : a,
      ),
    }));
    expect(displayNameInput.value).toBe('Edited Work Account');

    fireEvent.click(screen.getByRole('button', { name: '保存设置' }));
    await waitFor(() => {
      expect(
        useMailStore.getState().accounts.find((a) => a.id === target.id)?.displayName,
      ).toBe('Edited Work Account');
    });

    const { container } = render(<App />);
    await waitFor(() => {
      const separators = container.querySelectorAll('[role="separator"]');
      expect(separators.length).toBeGreaterThan(0);
      for (const sep of separators) {
        expect(sep.parentElement?.className).toContain('w-0');
      }
    });
  });

  it('renders available update badge in TitleBar and updater controls in SettingsModal', () => {
    useMailStore.setState({
      appVersion: '0.1.2',
      updateStatus: 'available',
      availableUpdate: {
        version: '0.1.3',
        currentVersion: '0.1.2',
        body: '修复若干同步稳定性问题',
      },
    });

    const onOpenSettings = vi.fn();
    render(
      <div>
        <TitleBar onOpenSettings={onOpenSettings} onOpenAddAccount={() => {}} />
        <SettingsModal open initialAccount={null} onClose={() => {}} />
      </div>,
    );

    const pill = screen.getByRole('button', { name: '新版本 v0.1.3' });
    expect(pill).toBeInTheDocument();
    fireEvent.click(pill);
    expect(onOpenSettings).toHaveBeenCalled();

    expect(screen.getByText('软件更新 (GitHub Release)')).toBeInTheDocument();
    expect(screen.getByText('v0.1.2')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: '立即下载并重启更新' }),
    ).toBeInTheDocument();
  });

  it('supports multi-select bulk move to trash and permanent delete in MessageListPane', async () => {
    await useMailStore.getState().init();
    await useMailStore.getState().setDemoMode(true);

    const initialInboxCount = useMailStore.getState().messages.length;
    expect(initialInboxCount).toBeGreaterThan(0);

    render(<MessageListPane width={376} />);

    // 1. 进入多选 -> 全选 -> 移至废纸篓
    fireEvent.click(screen.getByRole('button', { name: '多选' }));
    fireEvent.click(screen.getByRole('button', { name: '全选' }));
    expect(screen.getByText(`已选 ${initialInboxCount} 封`)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '移至废纸篓' }));
    await waitFor(() => {
      expect(useMailStore.getState().messages).toHaveLength(0);
      expect(useMailStore.getState().toast).toMatch(/已将 \d+ 封邮件移至废纸篓/);
    });

    // 2. 切到废纸篓 -> 多选 -> 全选 -> 彻底删除二次确认 -> 确认彻底删除
    await useMailStore.getState().selectScope(null, 'trash');
    await waitFor(() => {
      expect(useMailStore.getState().messages.length).toBe(initialInboxCount);
    });

    fireEvent.click(screen.getByRole('button', { name: '多选' }));
    fireEvent.click(screen.getByRole('button', { name: '全选' }));
    fireEvent.click(screen.getByRole('button', { name: '彻底删除' }));

    const confirmBtn = screen.getByRole('button', { name: '确认彻底删除' });
    expect(confirmBtn).toBeInTheDocument();
    expect(useMailStore.getState().messages.length).toBe(initialInboxCount);

    fireEvent.click(confirmBtn);
    await waitFor(() => {
      expect(useMailStore.getState().messages).toHaveLength(0);
      expect(useMailStore.getState().toast).toMatch(/已彻底删除 \d+ 封邮件/);
    });
  });

  it('supports one-click empty trash with inline confirmation in MessageListPane', async () => {
    await useMailStore.getState().init();
    await useMailStore.getState().setDemoMode(true);

    const inboxIds = useMailStore.getState().messages.map((m) => m.id);
    expect(inboxIds.length).toBeGreaterThan(0);
    await useMailStore.getState().bulkDeleteMessages(inboxIds, false);
    await useMailStore.getState().selectScope(null, 'trash');

    render(<MessageListPane width={376} />);

    const emptyBtn = screen.getByRole('button', { name: '清空废纸篓' });
    expect(emptyBtn).toBeInTheDocument();

    fireEvent.click(emptyBtn);
    const confirmEmptyBtn = screen.getByRole('button', { name: '确认清空' });
    expect(confirmEmptyBtn).toBeInTheDocument();
    expect(useMailStore.getState().messages.length).toBe(inboxIds.length);

    fireEvent.click(confirmEmptyBtn);
    await waitFor(() => {
      expect(useMailStore.getState().messages).toHaveLength(0);
      expect(screen.queryByRole('button', { name: '清空废纸篓' })).not.toBeInTheDocument();
      expect(useMailStore.getState().toast).toMatch(/已清空废纸篓（共 \d+ 封邮件）/);
    });
  });

  it('toggles account folders open and closed on single click and deduplicates folders in AccountSidebar', () => {
    useMailStore.setState({
      selectedAccountId: null,
      selectedFolderRole: 'inbox',
      flaggedOnly: false,
      accounts: [
        {
          id: 'acc-1',
          displayName: '13041646592@163.com',
          email: '13041646592@163.com',
          provider: 'netease163',
          authType: 'app_password',
          imapHost: 'imap.163.com',
          imapPort: 993,
          smtpHost: 'smtp.163.com',
          smtpPort: 465,
          proxyUrl: null,
          autoAppendSent: true,
          signature: 'Sent from openMail',
          colorHex: '#e11d48',
          syncStatus: 'online',
          lastSyncAt: 1700000000,
          statusDetail: 'IMAP NOOP 保活中',
          unreadCount: 0,
        },
      ],
      folders: [
        {
          id: 'acc-1:inbox',
          accountId: 'acc-1',
          remoteName: 'INBOX',
          displayName: '收件箱',
          role: 'inbox',
          unreadCount: 0,
        },
        {
          id: 'acc-1:sent',
          accountId: 'acc-1',
          remoteName: 'Sent',
          displayName: '已发送',
          role: 'sent',
          unreadCount: 0,
        },
        {
          id: 'acc-1:sent:已发送',
          accountId: 'acc-1',
          remoteName: '已发送',
          displayName: '已发送',
          role: 'sent',
          unreadCount: 0,
        },
        {
          id: 'acc-1:drafts',
          accountId: 'acc-1',
          remoteName: 'Drafts',
          displayName: '草稿箱',
          role: 'drafts',
          unreadCount: 0,
        },
        {
          id: 'acc-1:drafts:草稿箱',
          accountId: 'acc-1',
          remoteName: '草稿箱',
          displayName: '草稿箱',
          role: 'drafts',
          unreadCount: 0,
        },
      ],
    });

    render(
      <AccountSidebar
        width={260}
        onOpenAddAccount={() => {}}
        onSelectAccountSettings={() => {}}
      />,
    );

    // Initially collapsed
    expect(screen.queryByRole('button', { name: '已发送' })).not.toBeInTheDocument();

    // First single click expands and deduplicates standard folder roles
    const accountBtn = screen.getByRole('button', {
      name: /^13041646592@163\.com/,
    });
    expect(accountBtn).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(accountBtn);

    expect(accountBtn).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getAllByRole('button', { name: '已发送' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: '收件箱' })).toHaveLength(1);

    // Second single click collapses again
    fireEvent.click(accountBtn);
    expect(accountBtn).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('button', { name: '已发送' })).not.toBeInTheDocument();
  });

  it('updates account color immediately without reconnect and switches save label only on connection edits', async () => {
    await useMailStore.getState().init();
    await useMailStore.getState().setDemoMode(true);

    const target = useMailStore.getState().accounts[0];
    render(<SettingsModal open initialAccount={target} onClose={() => {}} />);

    // Preset swatch updates store color immediately without resetting status
    fireEvent.click(screen.getByRole('button', { name: '选择颜色 #10b981' }));
    await waitFor(() => {
      const updated = useMailStore.getState().accounts.find((a) => a.id === target.id);
      expect(updated?.colorHex).toBe('#10b981');
      expect(updated?.syncStatus).toBe('online');
    });

    // Custom color picker wheel also updates and commits custom hex
    const wheelInput = screen.getByLabelText('自定义颜色盘') as HTMLInputElement;
    fireEvent.change(wheelInput, { target: { value: '#12ab34' } });
    fireEvent.blur(wheelInput);
    await waitFor(() => {
      const updated = useMailStore.getState().accounts.find((a) => a.id === target.id);
      expect(updated?.colorHex).toBe('#12ab34');
      expect(updated?.syncStatus).toBe('online');
    });

    // Initially no connection changes -> label is 保存设置; changing proxy flips to 保存并重连
    expect(screen.getByRole('button', { name: '保存设置' })).toBeInTheDocument();
    const proxyInput = screen.getByPlaceholderText(
      '留空自动（Gmail 优先系统代理），或 127.0.0.1:端口',
    );
    fireEvent.change(proxyInput, { target: { value: 'http://127.0.0.1:7897' } });
    expect(screen.getByRole('button', { name: '保存并重连' })).toBeInTheDocument();
  });

  it('closes SettingsModal on Escape and scopes single-account vs global left-right split layout', async () => {
    await useMailStore.getState().init();
    await useMailStore.getState().setDemoMode(true);

    const accounts = useMailStore.getState().accounts;
    expect(accounts.length).toBeGreaterThanOrEqual(2);
    const first = accounts[0];
    const second = accounts[1];

    // 1. Single-account scoped mode: no global tabs, no other account email, Esc closes
    const onCloseSingle = vi.fn();
    const { unmount } = render(
      <SettingsModal open initialAccount={first} onClose={onCloseSingle} />,
    );

    expect(screen.queryByRole('button', { name: '常规与外观' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Gmail OAuth2' })).not.toBeInTheDocument();
    expect(screen.queryByText(second.email)).not.toBeInTheDocument();
    expect(screen.getByDisplayValue(first.email)).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onCloseSingle).toHaveBeenCalledTimes(1);
    unmount();

    // 2. Global settings mode: all tabs visible, left-right account list switches right editor, Esc closes
    const onCloseGlobal = vi.fn();
    render(<SettingsModal open initialAccount={null} onClose={onCloseGlobal} />);

    expect(screen.getByRole('button', { name: '常规与外观' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '远程同步' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Gmail OAuth2' })).toBeInTheDocument();
    const accountsTab = screen.getByRole('button', {
      name: `账号管理 (${accounts.length})`,
    });
    expect(accountsTab).toBeInTheDocument();

    fireEvent.click(accountsTab);
    expect(screen.getByText(`已绑定账号 (${accounts.length})`)).toBeInTheDocument();
    expect(screen.getByDisplayValue(first.email)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: new RegExp(second.email) }));
    await waitFor(() => {
      expect(screen.getByDisplayValue(second.email)).toBeInTheDocument();
      expect(screen.getByDisplayValue(second.displayName)).toBeInTheDocument();
    });

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onCloseGlobal).toHaveBeenCalledTimes(1);
  });

  it('updates account color quickly from sidebar right-click context menu without reconnecting', async () => {
    await useMailStore.getState().init();
    await useMailStore.getState().setDemoMode(true);

    const target = useMailStore.getState().accounts[0];
    const originalStatus = target.syncStatus;

    render(
      <AccountSidebar
        width={260}
        onOpenAddAccount={() => {}}
        onSelectAccountSettings={() => {}}
      />,
    );

    fireEvent.contextMenu(screen.getByText(target.email));
    expect(screen.getByRole('menu')).toBeInTheDocument();
    expect(screen.getByText('快捷标识色')).toBeInTheDocument();
    expect(screen.getByLabelText('快捷自定义颜色盘')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '快捷选择颜色 #10b981' }));
    await waitFor(() => {
      const updated = useMailStore.getState().accounts.find((a) => a.id === target.id);
      expect(updated?.colorHex).toBe('#10b981');
      expect(updated?.syncStatus).toBe(originalStatus);
    });
  });

  it('sets vault PIN and unlocks stored 16-char app password read-only without marking form dirty', async () => {
    await useMailStore.getState().init();
    await useMailStore.getState().setDemoMode(true);
    useMailStore.setState((s) => ({
      settings: { ...s.settings, vaultPinConfigured: false },
    }));

    const appPwdAccount = useMailStore
      .getState()
      .accounts.find((a) => a.authType === 'app_password' && a.provider === 'gmail') ??
      useMailStore.getState().accounts.find((a) => a.authType === 'app_password')!;
    expect(appPwdAccount).toBeDefined();

    render(<SettingsModal open initialAccount={appPwdAccount} onClose={() => {}} />);

    // Open unlock panel for first-time PIN setup
    fireEvent.click(screen.getByRole('button', { name: '解锁查看已存密码' }));
    fireEvent.change(screen.getByPlaceholderText('设置 PIN / 解锁密码（4–32 位）'), {
      target: { value: '246810' },
    });
    fireEvent.change(screen.getByPlaceholderText('再次确认 PIN / 解锁密码'), {
      target: { value: '246810' },
    });
    fireEvent.click(screen.getByRole('button', { name: '设置并解锁查看' }));

    await waitFor(() => {
      expect(screen.getByTestId('revealed-account-password')).toBeInTheDocument();
      expect(useMailStore.getState().settings.vaultPinConfigured).toBe(true);
    });
    // Must not flip save button to 保存并重连
    expect(screen.getByRole('button', { name: '保存设置' })).toBeInTheDocument();

    // Hide manually
    fireEvent.click(screen.getByRole('button', { name: '立即隐藏' }));
    expect(screen.queryByTestId('revealed-account-password')).not.toBeInTheDocument();

    // Reopen and verify wrong PIN is rejected
    fireEvent.click(screen.getByRole('button', { name: '解锁查看已存密码' }));
    const pinInput = screen.getByPlaceholderText('输入 PIN 码或解锁密码');
    fireEvent.change(pinInput, { target: { value: '111111' } });
    fireEvent.click(screen.getByRole('button', { name: '解锁查看' }));
    await waitFor(() => {
      expect(screen.getByText('解锁 PIN / 密码错误')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('revealed-account-password')).not.toBeInTheDocument();

    // Correct PIN reveals password again
    fireEvent.change(pinInput, { target: { value: '246810' } });
    fireEvent.click(screen.getByRole('button', { name: '解锁查看' }));
    await waitFor(() => {
      expect(screen.getByTestId('revealed-account-password')).toBeInTheDocument();
    });
  });

  it('toggles autoLoadRemoteImages from MessageReaderPane banner and syncs with SettingsModal', async () => {
    await useMailStore.getState().init();
    await useMailStore.getState().setDemoMode(true);
    useMailStore.setState((s) => ({
      settings: { ...s.settings, autoLoadRemoteImages: false },
    }));

    const baseMsg = useMailStore.getState().messages[0];
    const msgA = {
      id: 'msg-img-a',
      accountId: baseMsg.accountId,
      folderRole: 'inbox' as const,
      uid: 901,
      messageId: '<a@example.com>',
      threadId: null,
      category: 'updates' as const,
      senderName: 'Gemini',
      senderEmail: 'noreply@google.com',
      recipients: [{ name: 'Me', email: 'me@example.com' }],
      subject: 'Remote Image A',
      snippet: 'Preview A',
      receivedAt: 1700000000,
      isUnread: true,
      isFlagged: false,
      hasAttachments: false,
      bodyText: 'hello A',
      bodyHtml:
        '<p>Hello</p><img src="https://example.com/banner-a.png" alt="bannerA" /><img src="https://example.com/track.gif" width="1" height="1" />',
      attachments: [],
    };
    const msgB = {
      ...msgA,
      id: 'msg-img-b',
      uid: 902,
      subject: 'Remote Image B',
      bodyHtml: '<p>World</p><img src="https://example.com/banner-b.png" alt="bannerB" />',
    };

    useMailStore.setState({ selectedMessageDetail: msgA });
    const { rerender } = render(<MessageReaderPane />);

    // Default blocked state
    const toggleBtn = screen.getByRole('switch', {
      name: '自动经本地代理安全加载远程图片',
    });
    expect(toggleBtn).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByRole('button', { name: '经本地代理安全加载' })).toBeInTheDocument();
    const iframeA = screen.getByTitle('mail-body-msg-img-a') as HTMLIFrameElement;
    expect(iframeA.srcdoc).toContain('data-blocked-remote="1"');

    // Enable auto-load -> immediately loads remote image while keeping tracker hidden
    fireEvent.click(toggleBtn);
    await waitFor(() => {
      expect(useMailStore.getState().settings.autoLoadRemoteImages).toBe(true);
      expect(toggleBtn).toHaveAttribute('aria-checked', 'true');
      expect(screen.queryByRole('button', { name: '经本地代理安全加载' })).not.toBeInTheDocument();
    });
    expect(iframeA.srcdoc).toContain('banner-a.png');
    expect(iframeA.srcdoc).toContain('display:none !important');

    // Switching to another message auto-loads immediately without clicking
    useMailStore.setState({ selectedMessageDetail: msgB });
    rerender(<MessageReaderPane />);
    const iframeB = screen.getByTitle('mail-body-msg-img-b') as HTMLIFrameElement;
    expect(iframeB.srcdoc).toContain('banner-b.png');
    expect(iframeB.srcdoc).not.toContain('data-blocked-remote="1"');

    // SettingsModal checkbox reflects enabled state
    const { unmount: unmountSettings } = render(
      <SettingsModal open initialAccount={null} onClose={() => {}} />,
    );
    const settingsCheckbox = screen.getByRole('checkbox', {
      name: /自动经本地代理安全加载远程图片/,
    }) as HTMLInputElement;
    expect(settingsCheckbox.checked).toBe(true);
    unmountSettings();

    // Disable auto-load -> immediately reverts to blocked state
    fireEvent.click(
      screen.getByRole('switch', { name: '自动经本地代理安全加载远程图片' }),
    );
    await waitFor(() => {
      expect(useMailStore.getState().settings.autoLoadRemoteImages).toBe(false);
    });
    expect(iframeB.srcdoc).toContain('data-blocked-remote="1"');
  });

  it('shows clear unread badge in MessageListPane and supports collapsing accounts section in AccountSidebar', async () => {
    await useMailStore.getState().init();
    await useMailStore.getState().setDemoMode(true);

    const accounts = useMailStore.getState().accounts;
    const msgs = useMailStore.getState().messages;
    const unreadCount = msgs.filter((m) => m.isUnread).length;
    expect(unreadCount).toBeGreaterThan(0);

    // jsdom reports clientHeight/clientWidth as 0; stub them so @tanstack/react-virtual renders rows
    const origClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
    const origClientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, value: 800 });
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, value: 376 });

    try {
      const { unmount } = render(<MessageListPane width={376} />);
      await waitFor(() => {
        // Filter button also says "未读", so unread rows add extra badge nodes
        expect(screen.getAllByText('未读').length).toBeGreaterThan(1);
      });
      // Mark all messages read in store -> only the filter toggle text "未读" remains
      useMailStore.setState({
        messages: msgs.map((m) => ({ ...m, isUnread: false })),
      });
      await waitFor(() => {
        expect(screen.getAllByText('未读')).toHaveLength(1);
      });
      unmount();
    } finally {
      if (origClientHeight) {
        Object.defineProperty(HTMLElement.prototype, 'clientHeight', origClientHeight);
      }
      if (origClientWidth) {
        Object.defineProperty(HTMLElement.prototype, 'clientWidth', origClientWidth);
      }
    }

    // Collapsible 邮箱账号 (N) section in AccountSidebar
    render(
      <AccountSidebar
        width={260}
        onOpenAddAccount={() => {}}
        onSelectAccountSettings={() => {}}
      />,
    );
    const collapseBtn = screen.getByRole('button', { name: '收起邮箱账号列表' });
    expect(collapseBtn).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText(accounts[0].email)).toBeInTheDocument();

    fireEvent.click(collapseBtn);
    const expandBtn = screen.getByRole('button', { name: '展开邮箱账号列表' });
    expect(expandBtn).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText(accounts[0].email)).not.toBeInTheDocument();

    fireEvent.click(expandBtn);
    expect(screen.getByText(accounts[0].email)).toBeInTheDocument();
  });

  it('supports configuring default send account and picking sender from TitleBar compose dropdown', async () => {
    await useMailStore.getState().init();
    await useMailStore.getState().setDemoMode(true);

    const accounts = useMailStore.getState().accounts;
    expect(accounts.length).toBeGreaterThanOrEqual(2);
    const second = accounts[1];
    const openComposeSpy = vi.spyOn(mailApi, 'windowOpenCompose').mockResolvedValue(undefined);

    // 1. Set default send account from SettingsModal
    const { unmount: unmountSettings } = render(
      <SettingsModal open initialAccount={null} onClose={() => {}} />,
    );
    const defaultSelect = screen.getByLabelText('默认发信邮箱') as HTMLSelectElement;
    fireEvent.change(defaultSelect, { target: { value: second.id } });
    await waitFor(() => {
      expect(useMailStore.getState().settings.defaultSendAccountId).toBe(second.id);
    });
    unmountSettings();

    // 2. TitleBar split compose dropdown shows 默认 badge and opens compose with chosen account
    useMailStore.setState({ selectedAccountId: null });
    const { unmount: unmountBar } = render(
      <TitleBar onOpenSettings={() => {}} onOpenAddAccount={() => {}} />,
    );
    fireEvent.click(screen.getByRole('button', { name: '写邮件' }));
    expect(openComposeSpy).toHaveBeenCalledWith('new', null, second.id);

    fireEvent.click(screen.getByRole('button', { name: '选择发件邮箱撰写新邮件' }));
    expect(screen.getByRole('menu')).toBeInTheDocument();
    expect(screen.getByText('默认')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('menuitem', { name: new RegExp(accounts[0].email) }));
    expect(openComposeSpy).toHaveBeenCalledWith('new', null, accounts[0].id);
    unmountBar();
    openComposeSpy.mockRestore();

    // 3. ComposeWindow with no accountId param selects the default send account
    render(<ComposeWindow />);
    await waitFor(() => {
      const senderBtn = screen.getByRole('button', { name: '发件账号' });
      expect(senderBtn).toHaveAttribute('data-account-id', second.id);
    });
  });

  it('configures AI providers (DeepSeek/MiniMax) in SettingsModal with masked key preview and connectivity test', async () => {
    await useMailStore.getState().init();
    const saveSpy = vi.spyOn(mailApi, 'aiProviderSave').mockImplementation(async (payload) => {
      const cur = useMailStore.getState().settings;
      return {
        ...cur,
        activeAiProviderId: payload.id,
        aiProviders: [
          {
            id: payload.id,
            name: payload.name,
            baseUrl: payload.baseUrl,
            model: payload.model,
            proxyUrl: payload.proxyUrl,
            apiKeyConfigured: true,
            apiKeyPreview: 'sk-1••••9999',
          },
        ],
      };
    });
    const testSpy = vi.spyOn(mailApi, 'aiTestConnection').mockResolvedValue({
      ok: true,
      latencyMs: 320,
      model: 'MiniMax-M3.1-Flash',
      replyPreview: '连接正常',
    });

    try {
      render(<SettingsModal open initialAccount={null} initialTab="ai" onClose={() => {}} />);

      expect(screen.getByText('AI 厂商预设 (6)')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: /MiniMax/ }));

      fireEvent.change(screen.getByPlaceholderText('粘贴 MiniMax API Key（sk-...）'), {
        target: { value: 'sk-1234567890abcdef9999' },
      });

      fireEvent.click(screen.getByRole('button', { name: '测试连接' }));
      await waitFor(() => {
        expect(screen.getByText(/连接成功 · MiniMax-M3\.1-Flash \(320ms\)/)).toBeInTheDocument();
      });
      expect(testSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'minimax',
          apiKey: 'sk-1234567890abcdef9999',
        }),
      );

      fireEvent.click(screen.getByRole('button', { name: '保存并设为默认' }));
      await waitFor(() => {
        expect(saveSpy).toHaveBeenCalledWith(
          expect.objectContaining({
            id: 'minimax',
            setActive: true,
          }),
        );
        expect(useMailStore.getState().settings.activeAiProviderId).toBe('minimax');
      });

      // Raw key input must be cleared and replaced by masked preview placeholder
      expect(
        screen.getByPlaceholderText('已加密存储 (sk-1••••9999)，留空保持不变'),
      ).toHaveValue('');
    } finally {
      saveSpy.mockRestore();
      testSpy.mockRestore();
    }
  });

  it('renders Apple Mail-style AI digest category cards and jumps to highlighted messages', async () => {
    await useMailStore.getState().init();
    useMailStore.setState((s) => ({
      settings: {
        ...s.settings,
        activeAiProviderId: 'deepseek',
        aiProviders: [
          {
            id: 'deepseek',
            name: 'DeepSeek',
            baseUrl: 'https://api.deepseek.com',
            model: 'deepseek-chat',
            proxyUrl: 'direct',
            apiKeyConfigured: true,
            apiKeyPreview: 'sk-a••••wxyz',
          },
        ],
      },
    }));

    const digestSpy = vi.spyOn(mailApi, 'aiDigestMessages').mockImplementation(async (input) => ({
      rangeLabel: '今日收件箱',
      totalCount: 12,
      unreadCount: 5,
      senderCount: 4,
      generatedAt: 1700000000,
      usedAi: input.useAi,
      providerName: input.useAi ? 'DeepSeek' : null,
      model: input.useAi ? 'deepseek-chat' : null,
      overview: input.useAi ? '今日重点集中在评审确认与订单收据。' : '今日共 12 封邮件。',
      actionItems: input.useAi
        ? [{ messageId: 'msg-101', title: '确认周三评审时间', detail: 'Linus 等待回复' }]
        : [],
      categories: [
        {
          category: 'primary',
          label: '主要',
          count: 2,
          unreadCount: 1,
          senderCount: 2,
          topSenders: ['Linus'],
          summary: '主要包含项目评审确认邮件。',
          highlights: [
            {
              messageId: 'msg-101',
              sender: 'Linus',
              subject: 'Q4 架构评审纪要',
              category: 'primary',
              receivedAt: 1700000000,
            },
          ],
        },
        {
          category: 'transactions',
          label: '交易',
          count: 3,
          unreadCount: 1,
          senderCount: 2,
          topSenders: ['Steam'],
          summary: '来自 Steam 的收据通知。',
          highlights: [],
        },
        {
          category: 'updates',
          label: '更新',
          count: 4,
          unreadCount: 2,
          senderCount: 2,
          topSenders: ['GitHub'],
          summary: '来自 GitHub 的构建提醒。',
          highlights: [],
        },
        {
          category: 'promotions',
          label: '推广',
          count: 3,
          unreadCount: 1,
          senderCount: 2,
          topSenders: ['Google Gemini'],
          summary: '来自 Google Gemini 的活动邮件。',
          highlights: [],
        },
      ],
      reclassifiedCount: 0,
      aiError: null,
    }));

    const onOpenMessage = vi.fn();
    const onClose = vi.fn();

    try {
      render(
        <AiDigestModal
          open
          onClose={onClose}
          onOpenMessage={onOpenMessage}
          onOpenAiSettings={() => {}}
        />,
      );

      await waitFor(() => {
        expect(screen.getByText('主要')).toBeInTheDocument();
        expect(screen.getByText('交易')).toBeInTheDocument();
        expect(screen.getByText('更新')).toBeInTheDocument();
        expect(screen.getByText('推广')).toBeInTheDocument();
      });

      fireEvent.click(screen.getByRole('button', { name: 'AI 生成摘要' }));
      await waitFor(() => {
        expect(screen.getByText('今日重点集中在评审确认与订单收据。')).toBeInTheDocument();
        expect(screen.getByText('确认周三评审时间')).toBeInTheDocument();
      });

      fireEvent.click(screen.getByText('Q4 架构评审纪要'));
      expect(onOpenMessage).toHaveBeenCalledWith('msg-101');
      expect(onClose).toHaveBeenCalled();
    } finally {
      digestSpy.mockRestore();
    }
  });

  it('generates formatted email draft via AI compose panel and supports undo in ComposeWindow', async () => {
    const getSettingsSpy = vi.spyOn(mailApi, 'getSettings').mockResolvedValue({
      ...useMailStore.getState().settings,
      demoMode: true,
      activeAiProviderId: 'kimi',
      aiProviders: [
        {
          id: 'kimi',
          name: 'Kimi (Moonshot)',
          baseUrl: 'https://api.moonshot.cn/v1',
          model: 'kimi-k2.5',
          proxyUrl: 'direct',
          apiKeyConfigured: true,
          apiKeyPreview: 'sk-k••••1234',
        },
      ],
    });
    const composeSpy = vi.spyOn(mailApi, 'aiComposeDraft').mockResolvedValue({
      subject: '关于下周三项目评审会议的确认',
      body: '您好，\n\n跟进一下下周三的项目评审会议时间与议程。\n\n祝好！',
      providerName: 'Kimi (Moonshot)',
      model: 'kimi-k2.5',
    });

    try {
      render(<ComposeWindow />);
      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'AI 帮写' })).toBeInTheDocument();
      });

      const subjInput = screen.getByPlaceholderText('输入邮件主题...') as HTMLInputElement;
      const bodyInput = screen.getByPlaceholderText('在这里输入正文内容...') as HTMLTextAreaElement;
      fireEvent.change(subjInput, { target: { value: '旧主题' } });
      fireEvent.change(bodyInput, { target: { value: '旧草稿' } });

      fireEvent.click(screen.getByRole('button', { name: 'AI 帮写' }));
      fireEvent.change(screen.getByLabelText('AI 写作主题与要求'), {
        target: { value: '确认下周三评审时间' },
      });
      fireEvent.click(screen.getByRole('button', { name: '生成规范邮件' }));

      await waitFor(() => {
        expect(subjInput.value).toBe('关于下周三项目评审会议的确认');
        expect(bodyInput.value).toContain('跟进一下下周三的项目评审会议时间与议程');
      });

      // Undo restores exact prior subject & body
      fireEvent.click(screen.getByRole('button', { name: '撤销 AI 生成' }));
      expect(subjInput.value).toBe('旧主题');
      expect(bodyInput.value).toBe('旧草稿');
    } finally {
      getSettingsSpy.mockRestore();
      composeSpy.mockRestore();
    }
  });

  it('shows spinning refresh icon, scoped list overlay mask, and prevents duplicate triggers while syncing', async () => {
    await useMailStore.getState().init();
    await useMailStore.getState().setDemoMode(true);
    const accounts = useMailStore.getState().accounts;
    expect(accounts.length).toBeGreaterThan(0);

    let resolveSync!: () => void;
    const syncSpy = vi.spyOn(mailApi, 'accountSyncNow').mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveSync = resolve;
        }),
    );

    try {
      render(
        <div className="flex flex-col h-screen">
          <TitleBar onOpenSettings={() => {}} onOpenAddAccount={() => {}} />
          <div className="flex-1 min-h-0 flex">
            <MessageListPane width={376} />
          </div>
        </div>,
      );

      const refreshBtn = screen.getByRole('button', { name: '刷新邮件' });
      expect(refreshBtn).toBeEnabled();
      expect(screen.queryByTestId('message-list-sync-overlay')).not.toBeInTheDocument();

      fireEvent.click(refreshBtn);

      await waitFor(() => {
        expect(screen.getByTestId('message-list-sync-overlay')).toBeInTheDocument();
      });

      const busyBtn = screen.getByRole('button', { name: '正在刷新邮件' });
      expect(busyBtn).toBeDisabled();
      expect(busyBtn).toHaveAttribute('aria-busy', 'true');
      expect(busyBtn.querySelector('svg')?.className.baseVal ?? busyBtn.querySelector('svg')?.getAttribute('class')).toContain(
        'animate-spin',
      );
      expect(screen.getByText('正在刷新邮件...')).toBeInTheDocument();
      expect(screen.getByText(`全部 ${accounts.length} 个账号`)).toBeInTheDocument();

      // Re-clicking or invoking syncNow while syncing must not trigger duplicate calls
      fireEvent.click(busyBtn);
      await useMailStore.getState().syncNow(null);
      expect(syncSpy).toHaveBeenCalledTimes(1);

      resolveSync();

      await waitFor(() => {
        expect(screen.queryByTestId('message-list-sync-overlay')).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: '刷新邮件' })).toBeEnabled();
      });
      const restoredBtn = screen.getByRole('button', { name: '刷新邮件' });
      expect(restoredBtn.querySelector('svg')?.getAttribute('class') ?? '').not.toContain(
        'animate-spin',
      );
      expect(useMailStore.getState().toast).toBe('同步完成 · 已是最新');
    } finally {
      syncSpy.mockRestore();
    }
  });

  it('shows waiting overlay and disables range switch while generating AI digest', async () => {
    await useMailStore.getState().init();
    useMailStore.setState((s) => ({
      settings: {
        ...s.settings,
        activeAiProviderId: 'minimax',
        aiProviders: [
          {
            id: 'minimax',
            name: 'MiniMax',
            baseUrl: 'https://api.minimaxi.com/v1',
            model: 'MiniMax-M3.1-Flash',
            proxyUrl: 'direct',
            apiKeyConfigured: true,
            apiKeyPreview: 'sk-m••••8888',
          },
        ],
      },
    }));

    let resolveAi!: () => void;
    const digestSpy = vi.spyOn(mailApi, 'aiDigestMessages').mockImplementation(async (input) => {
      if (!input.useAi) {
        return {
          rangeLabel: '今日收件箱',
          totalCount: 5,
          unreadCount: 1,
          senderCount: 3,
          generatedAt: 1700000000,
          usedAi: false,
          providerName: null,
          model: null,
          overview: '今日共 5 封邮件。',
          actionItems: [],
          categories: [],
          reclassifiedCount: 0,
          aiError: null,
        };
      }
      await new Promise<void>((resolve) => {
        resolveAi = resolve;
      });
      return {
        rangeLabel: '今日收件箱',
        totalCount: 5,
        unreadCount: 1,
        senderCount: 3,
        generatedAt: 1700000001,
        usedAi: true,
        providerName: 'MiniMax',
        model: 'MiniMax-M3.1-Flash',
        overview: 'AI 已提炼出 1 条安全提醒。',
        actionItems: [],
        categories: [],
        reclassifiedCount: 0,
        aiError: null,
      };
    });

    try {
      render(
        <AiDigestModal
          open
          onClose={() => {}}
          onOpenMessage={() => {}}
          onOpenAiSettings={() => {}}
        />,
      );

      await waitFor(() => {
        expect(screen.getByText('今日共 5 封邮件。')).toBeInTheDocument();
      });
      expect(screen.queryByTestId('ai-digest-loading-overlay')).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'AI 生成摘要' }));

      await waitFor(() => {
        expect(screen.getByTestId('ai-digest-loading-overlay')).toBeInTheDocument();
      });
      expect(screen.getByText('正在生成 AI 邮件摘要...')).toBeInTheDocument();
      expect(screen.getByText(/MiniMax \(MiniMax-M3\.1-Flash\)/)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: '近 7 天' })).toBeDisabled();

      resolveAi();

      await waitFor(() => {
        expect(screen.queryByTestId('ai-digest-loading-overlay')).not.toBeInTheDocument();
        expect(screen.getByText('AI 已提炼出 1 条安全提醒。')).toBeInTheDocument();
      });
      expect(screen.getByRole('button', { name: '近 7 天' })).toBeEnabled();
    } finally {
      digestSpy.mockRestore();
    }
  });

  it('supports one-click free direct translation by default and optional AI refinement toggle with guide', async () => {
    await useMailStore.getState().init();
    const msg = {
      id: 'msg-en-1',
      accountId: 'acc-g1',
      folderRole: 'inbox' as const,
      uid: 1001,
      messageId: '<en@racknerd.test>',
      threadId: null,
      category: 'updates' as const,
      senderName: 'RackNerd',
      senderEmail: 'noreply@racknerd.com',
      recipients: [{ name: 'Me', email: 'me@example.com' }],
      subject: 'Reset your RackNerd VPS password',
      snippet: 'We received a request to reset your password',
      receivedAt: 1700000000,
      isUnread: false,
      isFlagged: false,
      hasAttachments: false,
      bodyText: 'Hello,\n\nWe received a request to reset your password.\nhttps://ctrl.racknerd.com/reset',
      bodyHtml: '',
      attachments: [],
    };

    const onOpenAiSettings = vi.fn();
    useMailStore.setState((s) => ({
      selectedMessageDetail: msg,
      settings: { ...s.settings, activeAiProviderId: null, aiProviders: [] },
    }));

    let resolveDirect!: () => void;
    const directSpy = vi.spyOn(mailApi, 'directTranslateMessage').mockImplementation(async (input) => {
      await new Promise<void>((resolve) => {
        resolveDirect = resolve;
      });
      return {
        messageId: input.messageId,
        targetLang: input.targetLang,
        translatedSubject: '重置您的 RackNerd VPS 密码',
        translatedBody: '您好，\n\n我们收到了重置密码的请求。\nhttps://ctrl.racknerd.com/reset',
        providerName: '微软翻译',
        model: '免费直译',
      };
    });
    const aiSpy = vi.spyOn(mailApi, 'aiTranslateMessage').mockImplementation(async (input) => ({
      messageId: input.messageId,
      targetLang: input.targetLang,
      translatedSubject: '【AI】重置您的 RackNerd VPS 密码',
      translatedBody: '您好（精译），我们收到了重置密码的请求。',
      providerName: 'MiniMax',
      model: 'MiniMax-M3.1-Flash',
    }));

    try {
      // 1. Even with NO AI API key configured, one-click translate works directly via free engine
      render(<MessageReaderPane onOpenAiSettings={onOpenAiSettings} />);
      fireEvent.click(screen.getByRole('button', { name: '一键翻译' }));

      await waitFor(() => {
        expect(screen.getByTestId('reader-translate-overlay')).toBeInTheDocument();
      });
      expect(screen.getByText(/微软 \/ Google 免费直译/)).toBeInTheDocument();

      resolveDirect();

      await waitFor(() => {
        expect(screen.queryByTestId('reader-translate-overlay')).not.toBeInTheDocument();
        expect(screen.getByText('重置您的 RackNerd VPS 密码')).toBeInTheDocument();
      });
      expect(screen.getByText('我们收到了重置密码的请求。')).toBeInTheDocument();
      expect(directSpy).toHaveBeenCalledTimes(1);
      expect(aiSpy).not.toHaveBeenCalled();

      // 2. Bilingual view shows both translated body and original iframe
      fireEvent.click(screen.getByRole('button', { name: '双语对照' }));
      expect(screen.getByText('我们收到了重置密码的请求。')).toBeInTheDocument();
      expect(screen.getByTitle('mail-body-msg-en-1')).toBeInTheDocument();

      // 3. Switch to original and back via top button -> hits memory cache (still 1 direct call)
      fireEvent.click(screen.getAllByRole('button', { name: '查看原文' })[0]);
      expect(screen.queryByText('重置您的 RackNerd VPS 密码')).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: '一键翻译' }));
      expect(screen.getByText('重置您的 RackNerd VPS 密码')).toBeInTheDocument();
      expect(directSpy).toHaveBeenCalledTimes(1);

      // 4. Switch engine to AI 精译 without AI key -> guides user to configure AI model
      fireEvent.click(screen.getByRole('button', { name: 'AI 精译' }));
      expect(screen.getByText(/尚未配置 AI 厂商 API Key/)).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: '前往配置 AI 模型' }));
      expect(onOpenAiSettings).toHaveBeenCalledTimes(1);

      // 5. After configuring AI provider, clicking AI 精译 calls aiTranslateMessage
      act(() => {
        useMailStore.setState((s) => ({
          settings: {
            ...s.settings,
            activeAiProviderId: 'minimax',
            aiProviders: [
              {
                id: 'minimax',
                name: 'MiniMax',
                baseUrl: 'https://api.minimaxi.com/v1',
                model: 'MiniMax-M3.1-Flash',
                proxyUrl: 'direct',
                apiKeyConfigured: true,
                apiKeyPreview: 'sk-m••••8888',
              },
            ],
          },
        }));
      });
      fireEvent.click(screen.getByRole('button', { name: 'AI 精译' }));
      await waitFor(() => {
        expect(aiSpy).toHaveBeenCalledTimes(1);
        expect(screen.getByText('【AI】重置您的 RackNerd VPS 密码')).toBeInTheDocument();
      });
    } finally {
      directSpy.mockRestore();
      aiSpy.mockRestore();
    }
  });

  it('keeps AI digest running after closing modal, cancels via abort API, and displays history with timestamps in sidebar workspace', async () => {
    await useMailStore.getState().init();
    useMailStore.setState((s) => ({
      accounts: [
        {
          id: 'acc-1',
          displayName: '工作邮箱',
          email: 'work@example.com',
          provider: 'gmail',
          authType: 'app_password',
          imapHost: 'imap.gmail.com',
          imapPort: 993,
          smtpHost: 'smtp.gmail.com',
          smtpPort: 465,
          proxyUrl: null,
          autoAppendSent: false,
          signature: '',
          colorHex: '#007aff',
          syncStatus: 'online',
          lastSyncAt: 1700000000,
          unreadCount: 0,
          statusDetail: null,
        },
      ],
      settings: {
        ...s.settings,
        activeAiProviderId: 'minimax',
        aiProviders: [
          {
            id: 'minimax',
            name: 'MiniMax',
            baseUrl: 'https://api.minimaxi.com/v1',
            model: 'MiniMax-M4',
            proxyUrl: 'direct',
            apiKeyConfigured: true,
            apiKeyPreview: 'sk-m••••8888',
          },
        ],
      },
    }));

    let resolveAi!: () => void;
    const digestSpy = vi.spyOn(mailApi, 'aiDigestMessages').mockImplementation(async (input) => {
      if (!input.useAi) {
        return {
          rangeLabel: '今日收件箱',
          totalCount: 3,
          unreadCount: 1,
          senderCount: 2,
          generatedAt: 1700000000,
          usedAi: false,
          providerName: null,
          model: null,
          overview: '今日共 3 封邮件。',
          actionItems: [],
          categories: [],
          reclassifiedCount: 0,
          aiError: null,
        };
      }
      await new Promise<void>((resolve) => {
        resolveAi = resolve;
      });
      return {
        rangeLabel: '今日收件箱',
        totalCount: 3,
        unreadCount: 1,
        senderCount: 2,
        generatedAt: 1700003600,
        usedAi: true,
        providerName: 'MiniMax',
        model: 'MiniMax-M4',
        overview: '后台生成的摘要已归档。',
        actionItems: [],
        categories: [],
        reclassifiedCount: 0,
        aiError: null,
      };
    });
    const cancelSpy = vi.spyOn(mailApi, 'aiDigestCancel').mockResolvedValue(1);

    try {
      const onClose = vi.fn();
      const { unmount } = render(
        <div>
          <AccountSidebar
            width={260}
            onOpenAddAccount={() => {}}
            onSelectAccountSettings={() => {}}
          />
          <AiDigestModal
            open
            onClose={onClose}
            onOpenMessage={() => {}}
            onOpenAiSettings={() => {}}
          />
        </div>,
      );

      await waitFor(() => {
        expect(screen.getByText('今日共 3 封邮件。')).toBeInTheDocument();
      });

      fireEvent.click(screen.getByRole('button', { name: 'AI 生成摘要' }));
      await waitFor(() => {
        expect(screen.getByTestId('ai-digest-loading-overlay')).toBeInTheDocument();
      });

      // Closing modal keeps background job alive & sidebar shows 生成中
      fireEvent.click(screen.getByRole('button', { name: '后台继续' }));
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(useMailStore.getState().aiDigestJob).not.toBeNull();
      expect(screen.getByText('生成中')).toBeInTheDocument();

      // Finish background job -> history stores entry with generated timestamp
      resolveAi();
      await waitFor(() => {
        expect(useMailStore.getState().aiDigestJob).toBeNull();
        expect(useMailStore.getState().aiDigestHistory).toHaveLength(1);
      });
      unmount();

      // Open workspace and verify saved history & generation timestamp are visible
      render(<AiDigestWorkspace onOpenMessage={() => {}} onOpenAiSettings={() => {}} />);
      expect(screen.getByText('后台生成的摘要已归档。')).toBeInTheDocument();
      expect(screen.getByText(/生成于/)).toBeInTheDocument();
      expect(screen.getByText(/生成时间：/)).toBeInTheDocument();

      // Starting another job and clicking 停止生成 calls backend cancel API
      fireEvent.click(screen.getByRole('button', { name: 'AI 生成摘要' }));
      await waitFor(() => {
        expect(screen.getByTestId('digest-workspace-running-card')).toBeInTheDocument();
      });
      fireEvent.click(screen.getAllByRole('button', { name: /停止生成/ })[0]);
      await waitFor(() => {
        expect(cancelSpy).toHaveBeenCalledTimes(1);
        expect(useMailStore.getState().aiDigestJob).toBeNull();
      });
    } finally {
      digestSpy.mockRestore();
      cancelSpy.mockRestore();
    }
  });

  it('converts typed recipients into removable chips and validates addresses without duplicating sender email in ComposeWindow', async () => {
    const getSettingsSpy = vi.spyOn(mailApi, 'getSettings').mockResolvedValue({
      ...useMailStore.getState().settings,
      demoMode: true,
    });
    const listSpy = vi.spyOn(mailApi, 'accountsList').mockResolvedValue([
      {
        id: 'acc-email-dup',
        displayName: 'song13069567633@gmail.com',
        email: 'song13069567633@gmail.com',
        provider: 'gmail',
        authType: 'app_password',
        imapHost: 'imap.gmail.com',
        imapPort: 993,
        smtpHost: 'smtp.gmail.com',
        smtpPort: 587,
        proxyUrl: 'http://127.0.0.1:7897',
        autoAppendSent: false,
        signature: 'Sent from openMail',
        colorHex: '#e11d48',
        syncStatus: 'online',
        lastSyncAt: 1700000000,
        unreadCount: 0,
        statusDetail: null,
      },
    ]);

    try {
      render(<ComposeWindow />);
      await waitFor(() => {
        const senderBtn = screen.getByRole('button', { name: '发件账号' });
        expect(senderBtn).toHaveAttribute('data-account-id', 'acc-email-dup');
      });

      // Sender label deduplicates identical displayName & email and shows Gmail badge
      const senderBtn = screen.getByRole('button', { name: '发件账号' });
      expect(senderBtn.textContent).toContain('Gmail');
      expect(senderBtn.textContent?.match(/song13069567633@gmail\.com/g)).toHaveLength(1);

      // Type recipient and press Enter -> turns into cohesive chip
      const toInput = screen.getByLabelText('收件人邮箱');
      fireEvent.change(toInput, { target: { value: '13069567633@163.com' } });
      fireEvent.keyDown(toInput, { key: 'Enter' });

      expect(screen.getAllByTestId('recipient-chip')).toHaveLength(1);
      expect(screen.getByText('13069567633@163.com')).toBeInTheDocument();

      // Paste multiple recipients -> splits into separate chips
      fireEvent.paste(toInput, {
        clipboardData: {
          getData: () => 'alice@example.com, bob@example.com',
        },
      });
      expect(screen.getAllByTestId('recipient-chip')).toHaveLength(3);

      // Remove one chip via X button
      fireEvent.click(screen.getByRole('button', { name: '移除 alice@example.com' }));
      expect(screen.getAllByTestId('recipient-chip')).toHaveLength(2);
    } finally {
      getSettingsSpy.mockRestore();
      listSpy.mockRestore();
    }
  });

  it('auto-saves external recipients as frequent contacts, supports arrow-key navigation, chip deletion, and sender dropdown keys', async () => {
    const accounts = [
      {
        id: 'acc-1',
        displayName: '工作邮箱',
        email: 'me-work@example.com',
        provider: 'netease163' as const,
        authType: 'app_password' as const,
        imapHost: 'imap.163.com',
        imapPort: 993,
        smtpHost: 'smtp.163.com',
        smtpPort: 465,
        proxyUrl: null,
        autoAppendSent: true,
        signature: 'Work Sig',
        colorHex: '#007aff',
        syncStatus: 'online' as const,
        lastSyncAt: 1700000000,
        unreadCount: 0,
        statusDetail: null,
      },
      {
        id: 'acc-2',
        displayName: 'Gmail 备份',
        email: 'me-backup@gmail.com',
        provider: 'gmail' as const,
        authType: 'app_password' as const,
        imapHost: 'imap.gmail.com',
        imapPort: 993,
        smtpHost: 'smtp.gmail.com',
        smtpPort: 587,
        proxyUrl: 'http://127.0.0.1:7897',
        autoAppendSent: false,
        signature: 'Backup Sig',
        colorHex: '#e11d48',
        syncStatus: 'online' as const,
        lastSyncAt: 1700000000,
        unreadCount: 0,
        statusDetail: null,
      },
    ];

    const getSettingsSpy = vi.spyOn(mailApi, 'getSettings').mockResolvedValue({
      ...useMailStore.getState().settings,
      demoMode: true,
    });
    const listSpy = vi.spyOn(mailApi, 'accountsList').mockResolvedValue(accounts);
    const contactsSpy = vi.spyOn(mailApi, 'contactsList').mockResolvedValue([
      {
        email: 'partner@external.org',
        displayName: 'Partner',
        useCount: 2,
        lastUsedAt: 1700000100,
      },
    ]);
    const deleteContactSpy = vi.spyOn(mailApi, 'contactsDelete').mockResolvedValue();

    try {
      render(<ComposeWindow />);
      await waitFor(() => {
        expect(screen.getByRole('button', { name: '发件账号' })).toHaveAttribute(
          'data-account-id',
          'acc-1',
        );
      });

      // Sender dropdown arrow-key navigation + Enter selection
      const senderBtn = screen.getByRole('button', { name: '发件账号' });
      fireEvent.keyDown(senderBtn, { key: 'ArrowDown' });
      await waitFor(() => {
        expect(screen.getByRole('listbox', { name: '选择发件账号列表' })).toBeInTheDocument();
      });
      const senderOpts = within(
        screen.getByRole('listbox', { name: '选择发件账号列表' }),
      ).getAllByRole('option');
      expect(senderOpts[0]).toHaveAttribute('aria-selected', 'true');
      fireEvent.keyDown(window, { key: 'ArrowDown' });
      await waitFor(() => {
        expect(senderOpts[1]).toHaveAttribute('aria-selected', 'true');
      });
      fireEvent.keyDown(window, { key: 'Enter' });
      await waitFor(() => {
        expect(senderBtn).toHaveAttribute('data-account-id', 'acc-2');
      });

      // Recipient input: ArrowDown on empty input shows own accounts & saved contacts
      const toInput = screen.getByLabelText('收件人邮箱');
      fireEvent.focus(toInput);
      fireEvent.keyDown(toInput, { key: 'ArrowDown' });
      const listbox = await screen.findByRole('listbox', { name: '收件人邮箱候选列表' });
      const options = within(listbox).getAllByRole('option');
      expect(options).toHaveLength(3);
      expect(within(listbox).getAllByText('我的账号')).toHaveLength(2);
      expect(within(listbox).getByText('常用联系人')).toBeInTheDocument();
      expect(options[0]).toHaveAttribute('aria-selected', 'true');

      // ArrowDown moves single highlight to second item, Enter picks it
      fireEvent.keyDown(toInput, { key: 'ArrowDown' });
      await waitFor(() => {
        expect(options[1]).toHaveAttribute('aria-selected', 'true');
        expect(options[0]).toHaveAttribute('aria-selected', 'false');
      });
      fireEvent.keyDown(toInput, { key: 'Enter' });
      expect(screen.getAllByTestId('recipient-chip')).toHaveLength(1);
      expect(
        within(screen.getByTestId('recipient-chip')).getByText('me-backup@gmail.com'),
      ).toBeInTheDocument();

      // ArrowLeft focuses chip, Delete removes it
      fireEvent.keyDown(toInput, { key: 'ArrowLeft' });
      await waitFor(() => {
        expect(screen.getByTestId('recipient-chip')).toHaveAttribute('data-focused', 'true');
      });
      fireEvent.keyDown(toInput, { key: 'Delete' });
      expect(screen.queryAllByTestId('recipient-chip')).toHaveLength(0);

      // Delete saved external contact directly from dropdown
      fireEvent.keyDown(toInput, { key: 'ArrowDown' });
      const deleteBtn = await screen.findByRole('button', {
        name: '删除常用联系人 partner@external.org',
      });
      fireEvent.mouseDown(deleteBtn);
      expect(deleteContactSpy).toHaveBeenCalledWith('partner@external.org', true);
    } finally {
      getSettingsSpy.mockRestore();
      listSpy.mockRestore();
      contactsSpy.mockRestore();
      deleteContactSpy.mockRestore();
    }
  });

  it('places Send button at bottom and confirms sending via modal with second Enter or click while Shift+Enter adds newline', async () => {
    const getSettingsSpy = vi.spyOn(mailApi, 'getSettings').mockResolvedValue({
      ...useMailStore.getState().settings,
      demoMode: true,
    });
    const listSpy = vi.spyOn(mailApi, 'accountsList').mockResolvedValue([
      {
        id: 'acc-send',
        displayName: '发件测试',
        email: 'sender@163.com',
        provider: 'netease163',
        authType: 'app_password',
        imapHost: 'imap.163.com',
        imapPort: 993,
        smtpHost: 'smtp.163.com',
        smtpPort: 465,
        proxyUrl: null,
        autoAppendSent: true,
        signature: 'Sig',
        colorHex: '#007aff',
        syncStatus: 'online',
        lastSyncAt: 1700000000,
        unreadCount: 0,
        statusDetail: null,
      },
    ]);
    const enqueueSpy = vi.spyOn(mailApi, 'outboxEnqueue').mockResolvedValue('outbox-1');
    const closeSpy = vi.spyOn(window, 'close').mockImplementation(() => {});

    try {
      render(<ComposeWindow />);
      await waitFor(() => {
        expect(screen.getByRole('button', { name: '发件账号' })).toHaveAttribute(
          'data-account-id',
          'acc-send',
        );
      });

      // Bottom send button lives inside footer, not top header
      const footer = screen.getByTestId('compose-send-btn').closest('footer');
      expect(footer).not.toBeNull();
      const header = document.querySelector('header');
      expect(header?.contains(screen.getByTestId('compose-send-btn'))).toBe(false);

      // Add recipient & subject & body
      const toInput = screen.getByLabelText('收件人邮箱');
      fireEvent.change(toInput, { target: { value: 'friend@example.com' } });
      fireEvent.keyDown(toInput, { key: 'Enter' });

      const bodyInput = screen.getByPlaceholderText('在这里输入正文内容...');
      // Shift+Enter does NOT open confirmation dialog
      fireEvent.keyDown(bodyInput, { key: 'Enter', shiftKey: true });
      expect(screen.queryByTestId('compose-send-confirm-modal')).not.toBeInTheDocument();

      // Plain Enter opens confirmation modal
      fireEvent.keyDown(bodyInput, { key: 'Enter' });
      expect(await screen.findByTestId('compose-send-confirm-modal')).toBeInTheDocument();
      expect(enqueueSpy).not.toHaveBeenCalled();

      // Escape cancels confirmation modal without sending
      fireEvent.keyDown(window, { key: 'Escape' });
      await waitFor(() => {
        expect(screen.queryByTestId('compose-send-confirm-modal')).not.toBeInTheDocument();
      });
      expect(enqueueSpy).not.toHaveBeenCalled();

      // Press Enter again -> modal opens -> second Enter sends immediately once
      fireEvent.keyDown(bodyInput, { key: 'Enter' });
      await screen.findByTestId('compose-send-confirm-modal');
      fireEvent.keyDown(window, { key: 'Enter' });
      await waitFor(() => {
        expect(enqueueSpy).toHaveBeenCalledTimes(1);
      });
      expect(enqueueSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          accountId: 'acc-send',
          to: ['friend@example.com'],
        }),
        true,
      );
      await waitFor(() => {
        expect(closeSpy).toHaveBeenCalledTimes(1);
      });
    } finally {
      getSettingsSpy.mockRestore();
      listSpy.mockRestore();
      enqueueSpy.mockRestore();
      closeSpy.mockRestore();
    }
  });

  it('moves Settings gear from TitleBar to bottom-left AccountSidebar and removes Demo UI controls', async () => {
    await useMailStore.getState().init();
    const onOpenSettings = vi.fn();

    const { unmount } = render(
      <div>
        <TitleBar onOpenSettings={onOpenSettings} onOpenAddAccount={() => {}} />
        <AccountSidebar
          width={240}
          onOpenAddAccount={() => {}}
          onOpenSettings={onOpenSettings}
          onSelectAccountSettings={() => {}}
        />
      </div>,
    );

    const header = document.querySelector('header');
    expect(header?.querySelector('button[aria-label="系统设置"]')).toBeNull();
    expect(screen.queryByText(/Demo 模式/)).not.toBeInTheDocument();

    const sidebarGear = screen.getByRole('button', { name: '系统设置' });
    fireEvent.click(sidebarGear);
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
    unmount();

    // SettingsModal has no built-in 6-account demo card
    render(<SettingsModal open initialAccount={null} onClose={() => {}} />);
    expect(screen.queryByText(/内置 6 账号 Demo 演示沙盒/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '常规与外观' })).toBeInTheDocument();
  });

  it('configures remote WebDAV directory sync (test, save, push, pull, clear) in SettingsModal', async () => {
    const testSpy = vi.spyOn(mailApi, 'remoteSyncTest').mockResolvedValue({
      ok: true,
      latencyMs: 36,
      remoteFileUrl: 'https://dav.example.com/dav/openmail-sync/openmail-sync-v1.enc',
      remoteSnapshotExists: true,
      message: '连接成功 (36ms) · 检测到已有加密同步文件',
    });
    const saveSpy = vi.spyOn(mailApi, 'remoteSyncSave').mockImplementation(async (payload) => ({
      ...useMailStore.getState().settings,
      remoteSync: {
        enabled: payload.enabled,
        serverUrl: payload.serverUrl,
        remoteDir: payload.remoteDir,
        username: payload.username,
        proxyUrl: payload.proxyUrl,
        autoPullOnStartup: payload.autoPullOnStartup,
        passwordConfigured: true,
        passphraseConfigured: true,
        lastSyncAt: null,
        lastSyncStatus: null,
      },
    }));
    const pushSpy = vi.spyOn(mailApi, 'remoteSyncPush').mockResolvedValue({
      ok: true,
      direction: 'push',
      syncedAt: 1750000000,
      accountsCount: 3,
      aiProvidersCount: 1,
      contactsCount: 5,
      digestsCount: 2,
      message: '已上传加密同步快照：3 个账号',
    });
    const pullSpy = vi.spyOn(mailApi, 'remoteSyncPull').mockResolvedValue({
      ok: true,
      direction: 'pull',
      syncedAt: 1750000010,
      accountsCount: 3,
      aiProvidersCount: 1,
      contactsCount: 5,
      digestsCount: 2,
      message: '已从远程同步恢复：3 个账号',
    });
    const clearSpy = vi.spyOn(mailApi, 'remoteSyncClear').mockResolvedValue({
      ...useMailStore.getState().settings,
      remoteSync: {
        enabled: false,
        serverUrl: '',
        remoteDir: '/openmail-sync',
        username: '',
        proxyUrl: null,
        autoPullOnStartup: false,
        passwordConfigured: false,
        passphraseConfigured: false,
        lastSyncAt: null,
        lastSyncStatus: null,
      },
    });

    try {
      render(<SettingsModal open initialAccount={null} initialTab="sync" onClose={() => {}} />);
      expect(screen.getByText('当前模式：仅本地加密存储（默认）')).toBeInTheDocument();

      fireEvent.change(screen.getByLabelText('远程服务器地址'), {
        target: { value: 'https://dav.example.com/dav/' },
      });
      fireEvent.change(screen.getByLabelText('远程同步目录'), {
        target: { value: '/openmail-sync' },
      });
      fireEvent.change(screen.getByLabelText('远程服务器用户名'), {
        target: { value: 'syncuser' },
      });
      fireEvent.change(screen.getByLabelText('远程服务器密码'), {
        target: { value: 'dav-secret' },
      });
      fireEvent.change(screen.getByLabelText('端到端同步加密口令'), {
        target: { value: 'my-strong-passphrase' },
      });

      fireEvent.click(screen.getByRole('button', { name: '测试连接' }));
      await waitFor(() => {
        expect(testSpy).toHaveBeenCalledTimes(1);
        expect(screen.getByText(/检测到已有加密同步文件/)).toBeInTheDocument();
      });

      fireEvent.click(screen.getByRole('button', { name: '上传加密同步' }));
      await waitFor(() => {
        expect(saveSpy).toHaveBeenCalledTimes(1);
        expect(pushSpy).toHaveBeenCalledTimes(1);
        expect(screen.getByText(/已上传加密同步快照：3 个账号/)).toBeInTheDocument();
      });

      fireEvent.click(screen.getByRole('button', { name: '从远程拉取同步' }));
      await waitFor(() => {
        expect(pullSpy).toHaveBeenCalledTimes(1);
        expect(screen.getByText(/已从远程同步恢复：3 个账号/)).toBeInTheDocument();
      });

      fireEvent.click(screen.getByRole('button', { name: '清除远程配置' }));
      await waitFor(() => {
        expect(clearSpy).toHaveBeenCalledTimes(1);
        expect(screen.getByText('当前模式：仅本地加密存储（默认）')).toBeInTheDocument();
      });
    } finally {
      testSpy.mockRestore();
      saveSpy.mockRestore();
      pushSpy.mockRestore();
      pullSpy.mockRestore();
      clearSpy.mockRestore();
    }
  });

  it('exports and imports encrypted account migration bundles in SettingsModal -> AccountMigrationModal', async () => {
    await useMailStore.getState().setDemoMode(true);
    const demoAccounts = useMailStore.getState().accounts;
    expect(demoAccounts.length).toBeGreaterThan(1);

    // Enable vault PIN to verify PIN enforcement during migration export
    const updatedWithPin = await mailApi.vaultPinSet('246810', null, true);
    useMailStore.setState({ settings: updatedWithPin });

    const exportSpy = vi.spyOn(mailApi, 'accountsMigrationExport');
    try {
      render(<SettingsModal open initialAccount={null} initialTab="accounts" onClose={() => {}} />);

      fireEvent.click(screen.getByRole('button', { name: '迁移账号（导出 / 导入）' }));
      const migrationDialog = await screen.findByRole('dialog', { name: '账号离线迁移' });
      expect(migrationDialog).toBeInTheDocument();

      // Validation: short passphrase
      fireEvent.change(within(migrationDialog).getByLabelText('设置迁移加密口令'), {
        target: { value: '123' },
      });
      fireEvent.change(within(migrationDialog).getByLabelText('确认迁移加密口令'), {
        target: { value: '123' },
      });
      fireEvent.click(within(migrationDialog).getByRole('button', { name: '导出加密迁移文件' }));
      expect(within(migrationDialog).getByText('迁移文件加密口令至少需要 6 个字符')).toBeInTheDocument();

      // Validation: mismatch passphrase
      fireEvent.change(within(migrationDialog).getByLabelText('设置迁移加密口令'), {
        target: { value: 'migrate-2026' },
      });
      fireEvent.change(within(migrationDialog).getByLabelText('确认迁移加密口令'), {
        target: { value: 'different-pass' },
      });
      fireEvent.click(within(migrationDialog).getByRole('button', { name: '导出加密迁移文件' }));
      expect(within(migrationDialog).getByText('两次输入的迁移加密口令不一致')).toBeInTheDocument();

      // Validation: missing vault PIN when enabled
      fireEvent.change(within(migrationDialog).getByLabelText('确认迁移加密口令'), {
        target: { value: 'migrate-2026' },
      });
      fireEvent.click(within(migrationDialog).getByRole('button', { name: '导出加密迁移文件' }));
      expect(
        within(migrationDialog).getByText('本机已启用凭据查看安全锁，请输入解锁 PIN / 密码'),
      ).toBeInTheDocument();

      // Valid PIN + passphrase exports bundle
      fireEvent.change(within(migrationDialog).getByLabelText('本机安全锁 PIN'), {
        target: { value: '246810' },
      });
      fireEvent.click(within(migrationDialog).getByRole('button', { name: '导出加密迁移文件' }));

      await waitFor(() => {
        expect(exportSpy).toHaveBeenCalledTimes(1);
        expect(within(migrationDialog).getByText(/已加密导出 \d+ 个账号及授权凭据/)).toBeInTheDocument();
      });

      const exportedResult = await exportSpy.mock.results[0].value;
      expect(exportedResult.fileName).toMatch(/^openmail-accounts-\d{8}\.openmail\.json$/);

      // Delete one account locally so import preview distinguishes new vs existing accounts
      const targetDelete = demoAccounts[0];
      await mailApi.accountDelete(targetDelete.id, true);
      await useMailStore.getState().refreshData();
      expect(useMailStore.getState().accounts.some((a) => a.email === targetDelete.email)).toBe(
        false,
      );

      // Switch to Import tab
      fireEvent.click(within(migrationDialog).getByRole('button', { name: '导入账号包' }));
      const fileInput = within(migrationDialog).getByLabelText('选择账号迁移文件');
      const file = new File([exportedResult.content], exportedResult.fileName, {
        type: 'application/json',
      });
      Object.defineProperty(file, 'text', {
        value: async () => exportedResult.content,
      });
      fireEvent.change(fileInput, { target: { files: [file] } });

      await waitFor(() => {
        expect(
          within(migrationDialog).getByText(`已选择：${exportedResult.fileName}`),
        ).toBeInTheDocument();
      });

      // Wrong passphrase fails preview
      fireEvent.change(within(migrationDialog).getByLabelText('输入迁移解密口令'), {
        target: { value: 'wrong-passphrase' },
      });
      fireEvent.click(within(migrationDialog).getByRole('button', { name: '解密并预览账号' }));
      await waitFor(() => {
        expect(within(migrationDialog).getByText('迁移口令错误，或迁移文件已损坏')).toBeInTheDocument();
      });

      // Correct passphrase shows preview with existing badges and imports missing account
      fireEvent.change(within(migrationDialog).getByLabelText('输入迁移解密口令'), {
        target: { value: 'migrate-2026' },
      });
      fireEvent.click(within(migrationDialog).getByRole('button', { name: '解密并预览账号' }));

      await waitFor(() => {
        expect(within(migrationDialog).getByText(new RegExp(targetDelete.email))).toBeInTheDocument();
        expect(within(migrationDialog).getAllByText('本机已存在').length).toBeGreaterThanOrEqual(1);
      });

      fireEvent.click(within(migrationDialog).getByRole('button', { name: '确认导入选中账号' }));
      await waitFor(() => {
        expect(within(migrationDialog).getByText(/迁移导入完成：新增 1 个/)).toBeInTheDocument();
        expect(useMailStore.getState().accounts.some((a) => a.email === targetDelete.email)).toBe(
          true,
        );
      });
    } finally {
      exportSpy.mockRestore();
    }
  });

  it('intercepts email iframe links (including nested spans & protocol-relative URLs) and opens them via default browser without enabling scripts', () => {
    const openSpy = vi.spyOn(accountDiagnostics, 'openExternalUrl').mockResolvedValue();
    const msg = {
      id: 'msg-links-1',
      accountId: 'acc-g1',
      folderRole: 'inbox' as const,
      uid: 2001,
      messageId: '<links@google.test>',
      threadId: null,
      category: 'updates' as const,
      senderName: 'Google AI Studio',
      senderEmail: 'noreply@google.com',
      recipients: [{ name: 'Me', email: 'me@example.com' }],
      subject: 'Introducing Gemini 4',
      snippet: 'Get Google AI Ultra',
      receivedAt: 1700000000,
      isUnread: false,
      isFlagged: false,
      hasAttachments: false,
      bodyText: '',
      bodyHtml:
        '<div><a href="//aistudio.google.com/ultra"><span>Get Google AI Ultra</span></a><a href="https://example.com/demo">Try demo</a></div>',
      attachments: [],
    };
    useMailStore.setState({ selectedMessageDetail: msg });

    try {
      render(<MessageReaderPane />);
      const iframe = screen.getByTitle('mail-body-msg-links-1') as HTMLIFrameElement;
      expect(iframe.getAttribute('sandbox')).toBe('allow-same-origin allow-popups');
      expect(iframe.getAttribute('sandbox')).not.toContain('allow-scripts');

      // Populate iframe document directly in jsdom to simulate loaded srcDoc
      const doc = iframe.contentDocument!;
      doc.open();
      doc.write(iframe.getAttribute('srcdoc') || '');
      doc.close();
      fireEvent.load(iframe);

      const nestedSpan = doc.querySelector('a span')!;
      expect(nestedSpan).not.toBeNull();
      fireEvent.click(nestedSpan, { bubbles: true, cancelable: true });
      expect(openSpy).toHaveBeenCalledWith('https://aistudio.google.com/ultra');

      const secondLink = doc.querySelectorAll('a')[1];
      fireEvent.click(secondLink, { bubbles: true, cancelable: true });
      expect(openSpy).toHaveBeenCalledWith('https://example.com/demo');
    } finally {
      openSpy.mockRestore();
    }
  });

  it('shows Outbox failure badge in AccountSidebar and supports retry and delete in OutboxWorkspace', async () => {
    const failedItem = {
      id: 'out-fail-1',
      accountId: 'acc-g1',
      to: ['target@example.com'],
      subject: '测试发送',
      status: 'failed' as const,
      retryCount: 8,
      lastError: 'SMTP 发信端口被代理节点拦截',
      createdAt: 1750000000,
    };
    const retrySpy = vi.spyOn(mailApi, 'outboxRetry').mockResolvedValue();
    const deleteSpy = vi.spyOn(mailApi, 'outboxDelete').mockResolvedValue();
    const listSpy = vi.spyOn(mailApi, 'outboxList').mockResolvedValue([failedItem]);

    useMailStore.setState((s) => ({
      settings: { ...s.settings, demoMode: false },
      accounts: [
        {
          id: 'acc-g1',
          displayName: 'Gmail',
          email: 'me@gmail.com',
          provider: 'gmail',
          authType: 'app_password',
          imapHost: 'imap.gmail.com',
          imapPort: 993,
          smtpHost: 'smtp.gmail.com',
          smtpPort: 587,
          proxyUrl: 'http://127.0.0.1:7897',
          autoAppendSent: false,
          signature: '',
          colorHex: '#e11d48',
          syncStatus: 'online',
          lastSyncAt: 1750000000,
          unreadCount: 0,
          statusDetail: null,
        },
      ],
      outboxItems: [failedItem],
      activeView: 'mail',
    }));

    try {
      const { unmount } = render(
        <AccountSidebar
          width={240}
          onOpenAddAccount={() => {}}
          onSelectAccountSettings={() => {}}
        />,
      );
      expect(screen.getByTestId('sidebar-outbox-badge')).toHaveTextContent('1');
      fireEvent.click(screen.getByRole('button', { name: /发件箱/ }));
      expect(useMailStore.getState().activeView).toBe('outbox');
      unmount();

      render(
        <OutboxWorkspace
          onOpenSentView={() => {}}
          onOpenAccountSettings={() => {}}
        />,
      );
      expect(screen.getByText('测试发送')).toBeInTheDocument();
      expect(screen.getByText('发送失败 (已重试 8 次)')).toBeInTheDocument();
      expect(screen.getByText(/SMTP 发信端口被代理节点拦截/)).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: '立即重试' }));
      await waitFor(() => {
        expect(retrySpy).toHaveBeenCalledWith('out-fail-1', false);
      });

      fireEvent.click(screen.getByRole('button', { name: '移除记录' }));
      await waitFor(() => {
        expect(deleteSpy).toHaveBeenCalledWith('out-fail-1', false);
      });
    } finally {
      retrySpy.mockRestore();
      deleteSpy.mockRestore();
      listSpy.mockRestore();
    }
  });

  it('keeps ComposeWindow open and displays real error banner when Tauri outbox delivery fails', async () => {
    eventMockState.listeners.clear();
    const prevTauri = (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};

    const getSettingsSpy = vi.spyOn(mailApi, 'getSettings').mockResolvedValue({
      ...useMailStore.getState().settings,
      demoMode: false,
    });
    const listSpy = vi.spyOn(mailApi, 'accountsList').mockResolvedValue([
      {
        id: 'acc-g-fail',
        displayName: 'Gmail',
        email: 'song@gmail.com',
        provider: 'gmail',
        authType: 'app_password',
        imapHost: 'imap.gmail.com',
        imapPort: 993,
        smtpHost: 'smtp.gmail.com',
        smtpPort: 587,
        proxyUrl: 'http://127.0.0.1:7897',
        autoAppendSent: false,
        signature: 'Sig',
        colorHex: '#e11d48',
        syncStatus: 'online',
        lastSyncAt: 1700000000,
        unreadCount: 0,
        statusDetail: null,
      },
    ]);
    const contactsSpy = vi.spyOn(mailApi, 'contactsList').mockResolvedValue([]);
    const enqueueSpy = vi.spyOn(mailApi, 'outboxEnqueue').mockImplementation(async () => {
      // Simulate immediate background failure event arriving right after enqueue returns
      window.setTimeout(() => {
        eventMockState.listeners.get('outbox:delivery_result')?.forEach((fn) => {
          fn({
            payload: {
              outboxId: 'out-fail-real',
              accountId: 'acc-g-fail',
              status: 'failed',
              retryCount: 1,
              error: 'SMTP 发信端口被代理节点拦截',
            },
          });
        });
      }, 20);
      return 'out-fail-real';
    });
    const closeSpy = vi.spyOn(window, 'close').mockImplementation(() => {});

    try {
      render(<ComposeWindow />);
      await waitFor(() => {
        expect(screen.getByRole('button', { name: '发件账号' })).toHaveAttribute(
          'data-account-id',
          'acc-g-fail',
        );
      });

      const toInput = screen.getByLabelText('收件人邮箱');
      fireEvent.change(toInput, { target: { value: 'dest@gmail.com' } });
      fireEvent.keyDown(toInput, { key: 'Enter' });

      fireEvent.click(screen.getByTestId('compose-send-btn'));
      await screen.findByTestId('compose-send-confirm-modal');
      fireEvent.click(screen.getByTestId('compose-confirm-send-btn'));

      await waitFor(() => {
        expect(screen.getByTestId('compose-status-banner')).toHaveTextContent(
          /发送失败：SMTP 发信端口被代理节点拦截/,
        );
      });
      expect(closeSpy).not.toHaveBeenCalled();
      expect(screen.getByTestId('compose-send-btn')).not.toBeDisabled();
    } finally {
      if (prevTauri === undefined) {
        delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
      } else {
        (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = prevTauri;
      }
      getSettingsSpy.mockRestore();
      listSpy.mockRestore();
      contactsSpy.mockRestore();
      enqueueSpy.mockRestore();
      closeSpy.mockRestore();
    }
  });
});
