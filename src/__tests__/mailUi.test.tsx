import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import App from '../App';
import { ComposeWindow } from '../components/compose/ComposeWindow';
import { mailApi } from '../services/mailApi';
import { useMailStore } from '../stores/useMailStore';
import {
  buildMailImgProxyUrl,
  prepareMailHtmlForIframe,
} from '../utils/sanitizeMailHtml';
import { transitionThemeWithErosion } from '../utils/themeTransition';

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
      expect(screen.getAllByText(/Alt\+3/).length).toBeGreaterThan(0);
    });

    const sigArea = screen.getByLabelText('签名档') as HTMLTextAreaElement;
    expect(sigArea.value).toContain('Work Demo');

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
      expect(screen.getAllByText(/Alt\+1/).length).toBeGreaterThan(0);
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
});
