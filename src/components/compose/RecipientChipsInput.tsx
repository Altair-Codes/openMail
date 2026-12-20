import { useMemo, useRef, useState } from 'react';
import { AlertCircle, X } from 'lucide-react';

export const EMAIL_ADDRESS_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function splitAddressTokens(raw: string): string[] {
  return raw
    .split(/[,;，；\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

interface RecipientChipsInputProps {
  id?: string;
  label: string;
  placeholder: string;
  recipients: string[];
  draft: string;
  suggestions?: { email: string; displayName: string; colorHex?: string }[];
  onChangeRecipients: (next: string[]) => void;
  onChangeDraft: (next: string) => void;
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
}: RecipientChipsInputProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [focused, setFocused] = useState(false);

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
  };

  const removeAt = (idx: number) => {
    onChangeRecipients(recipients.filter((_, i) => i !== idx));
    inputRef.current?.focus();
  };

  const filteredSuggestions = useMemo(() => {
    const q = draft.trim().toLowerCase();
    if (!focused || !q) return [];
    const existing = new Set(recipients.map((r) => r.toLowerCase()));
    return suggestions
      .filter(
        (s) =>
          !existing.has(s.email.toLowerCase()) &&
          (s.email.toLowerCase().includes(q) || s.displayName.toLowerCase().includes(q)),
      )
      .slice(0, 5);
  }, [draft, focused, recipients, suggestions]);

  return (
    <div className="relative flex-1 min-w-0">
      <div
        onClick={() => inputRef.current?.focus()}
        className="flex flex-wrap items-center gap-1.5 min-h-[30px] py-0.5 cursor-text"
      >
        {recipients.map((addr, idx) => {
          const valid = EMAIL_ADDRESS_RE.test(addr);
          return (
            <span
              key={`${addr}-${idx}`}
              data-testid="recipient-chip"
              title={valid ? addr : `邮箱格式无效：${addr}`}
              className={`inline-flex items-center gap-1.5 max-w-full pl-1 pr-1.5 py-0.5 rounded-full text-xs border transition select-none ${
                valid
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
          value={draft}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            setFocused(false);
            if (draft.trim()) {
              commitTokens(draft);
            }
          }}
          onChange={(e) => {
            const val = e.target.value;
            if (/[,;，；]/.test(val)) {
              commitTokens(val);
            } else {
              onChangeDraft(val);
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
            if (
              e.key === 'Enter' ||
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
            if (e.key === 'Backspace' && draft.length === 0 && recipients.length > 0) {
              e.preventDefault();
              removeAt(recipients.length - 1);
            }
          }}
          placeholder={recipients.length === 0 ? placeholder : '继续添加...'}
          className="flex-1 min-w-[140px] bg-transparent py-0.5 focus:outline-none text-xs text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400"
        />
      </div>

      {filteredSuggestions.length > 0 && (
        <div
          role="listbox"
          className="absolute left-0 top-full mt-1 z-40 w-80 max-w-full py-1 rounded-xl bg-white/95 dark:bg-zinc-900/95 backdrop-blur-xl border border-black/10 dark:border-white/12 shadow-xl text-xs"
        >
          {filteredSuggestions.map((s) => (
            <button
              key={s.email}
              type="button"
              role="option"
              aria-selected="false"
              onMouseDown={(e) => {
                e.preventDefault();
                commitTokens(s.email);
              }}
              className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[#007aff] hover:text-white text-left cursor-pointer"
            >
              <span
                className="w-2 h-2 rounded-full shrink-0"
                style={{ backgroundColor: s.colorHex ?? '#007aff' }}
              />
              <span className="truncate font-medium">{s.email}</span>
              {s.displayName && s.displayName.toLowerCase() !== s.email.toLowerCase() && (
                <span className="text-[11px] opacity-70 truncate">{s.displayName}</span>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
