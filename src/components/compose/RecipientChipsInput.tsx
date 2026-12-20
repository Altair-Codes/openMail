import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, Trash2, X } from 'lucide-react';

export const EMAIL_ADDRESS_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function splitAddressTokens(raw: string): string[] {
  return raw
    .split(/[,;，；\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export interface RecipientSuggestion {
  email: string;
  displayName: string;
  colorHex?: string;
  source?: 'account' | 'contact';
}

interface RecipientChipsInputProps {
  id?: string;
  label: string;
  placeholder: string;
  recipients: string[];
  draft: string;
  suggestions?: RecipientSuggestion[];
  onChangeRecipients: (next: string[]) => void;
  onChangeDraft: (next: string) => void;
  onDeleteSuggestion?: (email: string) => void;
  onEmptyEnter?: () => void;
}

function getChipInitial(email: string): string {
  const local = email.split('@')[0] || email;
  return local.slice(0, 1).toUpperCase();
}

export function RecipientChipsInput({
  id,
  label,
  placeholder,
  recipients,
  draft,
  suggestions = [],
  onChangeRecipients,
  onChangeDraft,
  onDeleteSuggestion,
  onEmptyEnter,
}: RecipientChipsInputProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const optionRefs = useRef<(HTMLDivElement | null)[]>([]);
  const [focused, setFocused] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  const [focusedChipIdx, setFocusedChipIdx] = useState<number | null>(null);

  const commitTokens = (raw: string) => {
    const tokens = splitAddressTokens(raw);
    if (tokens.length === 0) {
      onChangeDraft('');
      return;
    }
    const existing = new Set(recipients.map((r) => r.toLowerCase()));
    const next = [...recipients];
    for (const tok of tokens) {
      const low = tok.toLowerCase();
      if (!existing.has(low)) {
        existing.add(low);
        next.push(tok);
      }
    }
    onChangeRecipients(next);
    onChangeDraft('');
    setFocusedChipIdx(null);
    setMenuOpen(false);
    setActiveIdx(0);
  };

  const removeAt = (idx: number) => {
    const next = recipients.filter((_, i) => i !== idx);
    onChangeRecipients(next);
    setFocusedChipIdx((prev) => {
      if (prev === null || next.length === 0) return null;
      if (idx < prev) return prev - 1;
      if (idx === prev) return prev >= next.length ? next.length - 1 : prev;
      return prev;
    });
    inputRef.current?.focus();
  };

  const availableSuggestions = useMemo(() => {
    const existing = new Set(recipients.map((r) => r.toLowerCase()));
    const seen = new Set<string>();
    const out: RecipientSuggestion[] = [];
    for (const s of suggestions) {
      const low = s.email.trim().toLowerCase();
      if (!low || existing.has(low) || seen.has(low)) continue;
      seen.add(low);
      out.push(s);
    }
    return out;
  }, [recipients, suggestions]);

  const filteredSuggestions = useMemo(() => {
    if (!focused || !menuOpen) return [];
    const q = draft.trim().toLowerCase();
    if (!q) {
      return availableSuggestions.slice(0, 10);
    }
    return availableSuggestions
      .filter(
        (s) =>
          s.email.toLowerCase().includes(q) || s.displayName.toLowerCase().includes(q),
      )
      .slice(0, 10);
  }, [availableSuggestions, draft, focused, menuOpen]);

  useEffect(() => {
    if (filteredSuggestions.length === 0) {
      if (activeIdx !== 0) setActiveIdx(0);
      return;
    }
    if (activeIdx >= filteredSuggestions.length) {
      setActiveIdx(filteredSuggestions.length - 1);
    }
  }, [filteredSuggestions.length, activeIdx]);

  useEffect(() => {
    if (menuOpen && filteredSuggestions.length > 0) {
      optionRefs.current[activeIdx]?.scrollIntoView?.({ block: 'nearest' });
    }
  }, [activeIdx, menuOpen, filteredSuggestions.length]);

  const selectSuggestion = (s: RecipientSuggestion) => {
    commitTokens(s.email);
    inputRef.current?.focus();
  };

  return (
    <div className="relative flex-1 min-w-0">
      <div
        onClick={() => {
          setFocusedChipIdx(null);
          inputRef.current?.focus();
        }}
        className="flex flex-wrap items-center gap-1.5 min-h-[30px] py-0.5 cursor-text"
      >
        {recipients.map((addr, idx) => {
          const valid = EMAIL_ADDRESS_RE.test(addr);
          const chipFocused = focused && focusedChipIdx === idx;
          return (
            <span
              key={`${addr}-${idx}`}
              data-testid="recipient-chip"
              data-focused={chipFocused ? 'true' : 'false'}
              title={valid ? addr : `邮箱格式无效：${addr}`}
              className={`inline-flex items-center gap-1.5 max-w-full pl-1 pr-1.5 py-0.5 rounded-full text-xs border transition select-none ${
                chipFocused
                  ? 'ring-2 ring-[#007aff] bg-[#007aff]/20 border-[#007aff] text-zinc-900 dark:text-white'
                  : valid
                    ? 'bg-[#007aff]/12 dark:bg-sky-400/15 border-[#007aff]/30 dark:border-sky-400/35 text-zinc-900 dark:text-zinc-100'
                    : 'bg-rose-500/12 border-rose-500/40 text-rose-700 dark:text-rose-300'
              }`}
            >
              {valid ? (
                <span className="w-4 h-4 rounded-full bg-[#007aff] text-white text-[10px] font-semibold flex items-center justify-center shrink-0">
                  {getChipInitial(addr)}
                </span>
              ) : (
                <AlertCircle className="w-3.5 h-3.5 text-rose-500 shrink-0" />
              )}
              <span className="truncate max-w-[240px] font-medium">{addr}</span>
              <button
                type="button"
                aria-label={`移除 ${addr}`}
                onClick={(e) => {
                  e.stopPropagation();
                  removeAt(idx);
                }}
                className="p-0.5 rounded-full hover:bg-black/10 dark:hover:bg-white/15 text-zinc-500 hover:text-zinc-900 dark:text-zinc-300 dark:hover:text-white cursor-pointer shrink-0"
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          );
        })}

        <input
          ref={inputRef}
          id={id}
          type="text"
          aria-label={label}
          aria-expanded={filteredSuggestions.length > 0}
          aria-autocomplete="list"
          value={draft}
          onFocus={() => {
            setFocused(true);
            if (draft.trim().length > 0) {
              setMenuOpen(true);
              setActiveIdx(0);
            }
          }}
          onBlur={() => {
            setFocused(false);
            setMenuOpen(false);
            setFocusedChipIdx(null);
            if (draft.trim()) {
              commitTokens(draft);
            }
          }}
          onChange={(e) => {
            const val = e.target.value;
            setFocusedChipIdx(null);
            if (/[,;，；]/.test(val)) {
              commitTokens(val);
            } else {
              onChangeDraft(val);
              setMenuOpen(val.trim().length > 0);
              setActiveIdx(0);
            }
          }}
          onPaste={(e) => {
            const text = e.clipboardData.getData('text');
            if (/[,;，；\s]/.test(text)) {
              e.preventDefault();
              commitTokens(`${draft} ${text}`);
            }
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;

            const dropdownVisible = menuOpen && filteredSuggestions.length > 0;

            if (dropdownVisible) {
              if (e.key === 'ArrowDown' || (e.key === 'ArrowRight' && draft.length === 0)) {
                e.preventDefault();
                setActiveIdx((prev) => (prev + 1) % filteredSuggestions.length);
                return;
              }
              if (e.key === 'ArrowUp' || (e.key === 'ArrowLeft' && draft.length === 0)) {
                e.preventDefault();
                setActiveIdx(
                  (prev) => (prev - 1 + filteredSuggestions.length) % filteredSuggestions.length,
                );
                return;
              }
              if (e.key === 'Enter' || e.key === 'Tab') {
                e.preventDefault();
                const picked = filteredSuggestions[activeIdx] ?? filteredSuggestions[0];
                if (picked) selectSuggestion(picked);
                return;
              }
              if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                setMenuOpen(false);
                return;
              }
            } else {
              if (e.key === 'ArrowDown' && availableSuggestions.length > 0) {
                e.preventDefault();
                setFocusedChipIdx(null);
                setMenuOpen(true);
                setActiveIdx(0);
                return;
              }
              if (e.key === 'ArrowUp' && availableSuggestions.length > 0) {
                e.preventDefault();
                setFocusedChipIdx(null);
                setMenuOpen(true);
                setActiveIdx(Math.min(availableSuggestions.length, 10) - 1);
                return;
              }
              if (draft.length === 0 && recipients.length > 0) {
                if (e.key === 'ArrowLeft') {
                  e.preventDefault();
                  setFocusedChipIdx((prev) =>
                    prev === null ? recipients.length - 1 : Math.max(0, prev - 1),
                  );
                  return;
                }
                if (e.key === 'ArrowRight' && focusedChipIdx !== null) {
                  e.preventDefault();
                  setFocusedChipIdx((prev) =>
                    prev === null || prev >= recipients.length - 1 ? null : prev + 1,
                  );
                  return;
                }
                if ((e.key === 'Backspace' || e.key === 'Delete') && focusedChipIdx !== null) {
                  e.preventDefault();
                  removeAt(focusedChipIdx);
                  return;
                }
              }
            }

            if (
              e.key === ',' ||
              e.key === ';' ||
              (e.key === ' ' && draft.trim().includes('@')) ||
              (e.key === 'Tab' && draft.trim().length > 0)
            ) {
              if (draft.trim().length > 0) {
                e.preventDefault();
                commitTokens(draft);
              }
              return;
            }

            if (e.key === 'Enter') {
              if (draft.trim().length > 0) {
                e.preventDefault();
                commitTokens(draft);
              } else if (!e.shiftKey && !e.repeat && onEmptyEnter) {
                e.preventDefault();
                onEmptyEnter();
              }
              return;
            }

            if (e.key === 'Backspace' && draft.length === 0 && recipients.length > 0) {
              e.preventDefault();
              removeAt(recipients.length - 1);
            }
          }}
          placeholder={recipients.length === 0 ? placeholder : '继续添加...（↑↓选择）'}
          className="flex-1 min-w-[140px] bg-transparent py-0.5 focus:outline-none text-xs text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400"
        />
      </div>

      {filteredSuggestions.length > 0 && (
        <div
          role="listbox"
          aria-label={`${label}候选列表`}
          className="absolute left-0 top-full mt-1 z-40 w-[26rem] max-w-full max-h-64 overflow-y-auto mac-scrollbar py-1 rounded-xl bg-white/95 dark:bg-zinc-900/95 backdrop-blur-xl border border-black/10 dark:border-white/12 shadow-xl text-xs"
        >
          {filteredSuggestions.map((s, idx) => {
            const isActive = idx === activeIdx;
            const isContact = s.source === 'contact';
            return (
              <div
                key={s.email}
                ref={(el) => {
                  optionRefs.current[idx] = el;
                }}
                role="option"
                aria-selected={isActive}
                onMouseEnter={() => setActiveIdx(idx)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  selectSuggestion(s);
                }}
                className={`w-full px-3 py-1.5 flex items-center gap-2 text-left cursor-pointer transition-colors ${
                  isActive
                    ? 'bg-[#007aff] text-white'
                    : 'text-zinc-800 dark:text-zinc-100'
                }`}
              >
                <span
                  className="w-2 h-2 rounded-full shrink-0"
                  style={{ backgroundColor: s.colorHex ?? (isContact ? '#10b981' : '#007aff') }}
                />
                <span className="truncate font-medium flex-1 min-w-0">
                  {s.email}
                  {s.displayName && s.displayName.toLowerCase() !== s.email.toLowerCase() && (
                    <span className={`ml-1.5 text-[11px] ${isActive ? 'text-white/80' : 'opacity-65'}`}>
                      {s.displayName}
                    </span>
                  )}
                </span>
                <span
                  className={`px-1.5 py-0.5 rounded text-[10px] font-medium shrink-0 ${
                    isActive
                      ? 'bg-white/20 text-white'
                      : isContact
                        ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                        : 'bg-[#007aff]/12 text-[#007aff] dark:text-sky-300'
                  }`}
                >
                  {isContact ? '常用联系人' : '我的账号'}
                </span>
                {isContact && onDeleteSuggestion && (
                  <button
                    type="button"
                    aria-label={`删除常用联系人 ${s.email}`}
                    title="从常用联系人中删除"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      onDeleteSuggestion(s.email);
                    }}
                    className={`p-1 rounded transition cursor-pointer shrink-0 ${
                      isActive
                        ? 'hover:bg-white/20 text-white/85 hover:text-white'
                        : 'hover:bg-rose-500/15 text-zinc-400 hover:text-rose-500'
                    }`}
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
