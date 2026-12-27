import { useEffect, useRef, useState } from 'react';
import { TitleBar } from './components/layout/TitleBar';
import { AiDigestWorkspace } from './components/digest/AiDigestWorkspace';
import { MessageListPane } from './components/list/MessageListPane';
import { OutboxWorkspace } from './components/outbox/OutboxWorkspace';
import { AccountWizardModal } from './components/modals/AccountWizardModal';
import { AiDigestModal } from './components/modals/AiDigestModal';
import { SettingsModal } from './components/modals/SettingsModal';
import { MessageReaderPane } from './components/reader/MessageReaderPane';
import { AccountSidebar } from './components/sidebar/AccountSidebar';
import { mailApi } from './services/mailApi';
import { applyThemeClass, useMailStore } from './stores/useMailStore';
import type { AccountSummary } from './types/mail';

export default function App() {
  const {
    settings,
    accounts,
    messages,
    searchResults,
    selectedMessageId,
    activeView,
    toast,
    init,
    selectMessage,
    selectScope,
    setActiveView,
    setPaneWidths,
    syncNow,
  } = useMailStore();

  const [dragSidebarWidth, setDragSidebarWidth] = useState<number | null>(null);
  const [dragListWidth, setDragListWidth] = useState<number | null>(null);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [aiDigestOpen, setAiDigestOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<'general' | 'accounts' | 'sync' | 'ai' | 'oauth'>('general');
  const [settingsTargetAcc, setSettingsTargetAcc] = useState<AccountSummary | null>(null);
  const [settingsAutoTest, setSettingsAutoTest] = useState(false);

  const openAccountSettings = (acc: AccountSummary, opts?: { autoRunTest?: boolean }) => {
    setSettingsTargetAcc(acc);
    setSettingsAutoTest(Boolean(opts?.autoRunTest));
    setSettingsOpen(true);
  };

  const draggingRef = useRef<{
    type: 'sidebar' | 'list';
    startX: number;
    startWidth: number;
  } | null>(null);

  useEffect(() => {
    void init();
  }, [init]);

  // Listen to OS theme preference changes when theme === 'system'
  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    if (!mq) return;
    const listener = () => {
      if (useMailStore.getState().settings.theme === 'system') {
        applyThemeClass('system');
      }
    };
    mq.addEventListener?.('change', listener);
    return () => mq.removeEventListener?.('change', listener);
  }, []);

  // Wake backend IMAP & heartbeat workers immediately when OS network status changes
  useEffect(() => {
    const triggerProbe = () => {
      const state = useMailStore.getState();
      if (!state.settings.demoMode && state.accounts.length > 0) {
        void mailApi.accountSyncNow(null, false);
      }
    };
    window.addEventListener('online', triggerProbe);
    window.addEventListener('offline', triggerProbe);
    return () => {
      window.removeEventListener('online', triggerProbe);
      window.removeEventListener('offline', triggerProbe);
    };
  }, []);

  // Global mouse drag handlers for three-pane splitters
  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      const drag = draggingRef.current;
      if (!drag) return;
      const delta = e.clientX - drag.startX;
      if (drag.type === 'sidebar') {
        setDragSidebarWidth(Math.max(180, Math.min(340, drag.startWidth + delta)));
      } else {
        setDragListWidth(Math.max(260, Math.min(520, drag.startWidth + delta)));
      }
    };

    const onPointerUp = () => {
      const drag = draggingRef.current;
      if (!drag) return;
      draggingRef.current = null;
      const finalSidebar = dragSidebarWidth ?? useMailStore.getState().settings.sidebarWidth;
      const finalList = dragListWidth ?? useMailStore.getState().settings.listWidth;
      setDragSidebarWidth(null);
      setDragListWidth(null);
      setPaneWidths(finalSidebar, finalList);
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
    };
  }, [dragSidebarWidth, dragListWidth, setPaneWidths]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        const state = useMailStore.getState();
        void mailApi.windowOpenCompose(
          'new',
          null,
          state.selectedAccountId ?? state.settings.defaultSendAccountId,
        );
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'r') {
        e.preventDefault();
        void syncNow(useMailStore.getState().selectedAccountId);
        return;
      }

      const list = searchResults ?? messages;
      if (list.length === 0) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const idx = list.findIndex((m) => m.id === selectedMessageId);
        const nextIdx =
          e.key === 'ArrowDown'
            ? Math.min(list.length - 1, idx + 1)
            : Math.max(0, idx <= 0 ? 0 : idx - 1);
        const target = list[nextIdx];
        if (target) void selectMessage(target.id);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [messages, searchResults, selectedMessageId, selectMessage, syncNow]);

  const effectiveSidebarWidth = dragSidebarWidth ?? settings.sidebarWidth;
  const effectiveListWidth = dragListWidth ?? settings.listWidth;
  const hasAccounts = accounts.length > 0;

  return (
    <div className="h-screen w-screen flex overflow-hidden bg-transparent text-zinc-900 dark:text-zinc-100 rounded-none">
      {/* Full-height Frosted Sidebar (macOS traffic lights sit cleanly at top-left) */}
      <AccountSidebar
        width={effectiveSidebarWidth}
        onOpenAddAccount={() => setWizardOpen(true)}
        onOpenSettings={() => {
          setSettingsTargetAcc(null);
          setSettingsInitialTab('general');
          setSettingsAutoTest(false);
          setSettingsOpen(true);
        }}
        onSelectAccountSettings={openAccountSettings}
      />

      {/* Splitter 1 (zero-width layout footprint to prevent transparent background bleed in dark mode) */}
      <div className="relative w-0 shrink-0 z-20">
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="调整侧边栏宽度"
          onPointerDown={(e) => {
            draggingRef.current = {
              type: 'sidebar',
              startX: e.clientX,
              startWidth: effectiveSidebarWidth,
            };
          }}
          className="absolute inset-y-0 -left-[3px] w-[6px] cursor-col-resize hover:bg-[#007aff]/60 active:bg-[#007aff] transition-colors bg-transparent"
        />
      </div>

      {/* Right Workspace (Toolbar + Content) */}
      <div className="flex-1 min-w-0 h-full flex flex-col overflow-hidden bg-white dark:bg-zinc-950">
        <TitleBar
          onOpenSettings={() => {
            setSettingsTargetAcc(null);
            setSettingsInitialTab('general');
            setSettingsAutoTest(false);
            setSettingsOpen(true);
          }}
          onOpenAddAccount={() => setWizardOpen(true)}
          onOpenAiDigest={() => setAiDigestOpen(true)}
        />

        {!hasAccounts ? (
          <MessageReaderPane
            onOpenAddAccount={() => setWizardOpen(true)}
            onOpenSyncSettings={() => {
              setSettingsTargetAcc(null);
              setSettingsInitialTab('sync');
              setSettingsAutoTest(false);
              setSettingsOpen(true);
            }}
            onOpenAiSettings={() => {
              setSettingsTargetAcc(null);
              setSettingsInitialTab('ai');
              setSettingsAutoTest(false);
              setSettingsOpen(true);
            }}
          />
        ) : activeView === 'ai_digest' ? (
          <AiDigestWorkspace
            onOpenMessage={(msgId) => {
              setActiveView('mail');
              void selectMessage(msgId);
            }}
            onOpenAiSettings={() => {
              setSettingsTargetAcc(null);
              setSettingsInitialTab('ai');
              setSettingsAutoTest(false);
              setSettingsOpen(true);
            }}
          />
        ) : activeView === 'outbox' ? (
          <OutboxWorkspace
            onOpenSentView={() => void selectScope(null, 'sent')}
            onOpenAccountSettings={(acc) => openAccountSettings(acc)}
          />
        ) : (
          <div className="flex-1 min-h-0 flex overflow-hidden">
            <MessageListPane
              width={effectiveListWidth}
              onOpenAccountSettings={openAccountSettings}
              onOpenAiDigest={() => setAiDigestOpen(true)}
            />

            {/* Splitter 2 (zero-width layout footprint) */}
            <div className="relative w-0 shrink-0 z-20">
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label="调整邮件列表宽度"
                onPointerDown={(e) => {
                  draggingRef.current = {
                    type: 'list',
                    startX: e.clientX,
                    startWidth: effectiveListWidth,
                  };
                }}
                className="absolute inset-y-0 -left-[3px] w-[6px] cursor-col-resize hover:bg-[#007aff]/60 active:bg-[#007aff] transition-colors bg-transparent"
              />
            </div>

            <MessageReaderPane
              onOpenAddAccount={() => setWizardOpen(true)}
              onOpenSyncSettings={() => {
                setSettingsTargetAcc(null);
                setSettingsInitialTab('sync');
                setSettingsAutoTest(false);
                setSettingsOpen(true);
              }}
              onOpenAiSettings={() => {
                setSettingsTargetAcc(null);
                setSettingsInitialTab('ai');
                setSettingsAutoTest(false);
                setSettingsOpen(true);
              }}
            />
          </div>
        )}
      </div>

      {toast && (
        <div className="fixed bottom-4 right-4 z-50 px-3.5 py-2 rounded-xl bg-zinc-900/90 dark:bg-zinc-800/95 text-white text-xs shadow-lg border border-white/10 backdrop-blur-md">
          {toast}
        </div>
      )}

      <AccountWizardModal open={wizardOpen} onClose={() => setWizardOpen(false)} />
      <AiDigestModal
        open={aiDigestOpen}
        onClose={() => setAiDigestOpen(false)}
        onOpenMessage={(msgId) => {
          setActiveView('mail');
          void selectMessage(msgId);
        }}
        onOpenHistoryView={() => {
          setAiDigestOpen(false);
          setActiveView('ai_digest');
        }}
        onOpenAiSettings={() => {
          setAiDigestOpen(false);
          setSettingsTargetAcc(null);
          setSettingsInitialTab('ai');
          setSettingsAutoTest(false);
          setSettingsOpen(true);
        }}
      />
      <SettingsModal
        open={settingsOpen}
        initialAccount={settingsTargetAcc}
        initialTab={settingsInitialTab}
        autoRunTest={settingsAutoTest}
        onClose={() => {
          setSettingsOpen(false);
          setSettingsAutoTest(false);
        }}
        onOpenAddAccount={() => {
          setSettingsOpen(false);
          setSettingsAutoTest(false);
          setWizardOpen(true);
        }}
      />
    </div>
  );
}
