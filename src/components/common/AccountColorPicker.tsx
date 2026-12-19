import { useEffect, useRef, useState } from 'react';
import { Check, Pipette } from 'lucide-react';

export const ACCOUNT_PRESET_COLORS = [
  '#007aff',
  '#3b82f6',
  '#0ea5e9',
  '#06b6d4',
  '#10b981',
  '#84cc16',
  '#f59e0b',
  '#f97316',
  '#ef4444',
  '#e11d48',
  '#ec4899',
  '#8b5cf6',
] as const;

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

interface AccountColorPickerProps {
  value: string;
  onChange: (hex: string) => void;
  onCommit?: (hex: string) => void;
  hint?: string;
}

export function AccountColorPicker({
  value,
  onChange,
  onCommit,
  hint,
}: AccountColorPickerProps) {
  const normalizedValue = HEX_COLOR_RE.test(value.trim())
    ? value.trim().toLowerCase()
    : '#007aff';
  const [hexDraft, setHexDraft] = useState(normalizedValue);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastCommittedRef = useRef<string>(normalizedValue);

  useEffect(() => {
    setHexDraft(normalizedValue);
  }, [normalizedValue]);

  useEffect(() => {
    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
    };
  }, []);

  const commitImmediately = (hex: string) => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    const clean = hex.toLowerCase();
    onChange(clean);
    if (onCommit && clean !== lastCommittedRef.current) {
      lastCommittedRef.current = clean;
      onCommit(clean);
    }
  };

  const commitDebounced = (hex: string) => {
    const clean = hex.toLowerCase();
    onChange(clean);
    setHexDraft(clean);
    if (!onCommit) return;
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }
    debounceTimerRef.current = setTimeout(() => {
      debounceTimerRef.current = null;
      if (clean !== lastCommittedRef.current) {
        lastCommittedRef.current = clean;
        onCommit(clean);
      }
    }, 150);
  };

  const handleHexDraftCommit = () => {
    const raw = hexDraft.trim();
    const candidate = raw.startsWith('#') ? raw : `#${raw}`;
    if (HEX_COLOR_RE.test(candidate)) {
      commitImmediately(candidate);
    } else {
      setHexDraft(normalizedValue);
    }
  };

  const isCustomColor = !ACCOUNT_PRESET_COLORS.some(
    (c) => c.toLowerCase() === normalizedValue,
  );

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-1.5 flex-wrap">
        {ACCOUNT_PRESET_COLORS.map((c) => {
          const selected = c.toLowerCase() === normalizedValue;
          return (
            <button
              key={c}
              type="button"
              onClick={() => commitImmediately(c)}
              aria-label={`选择颜色 ${c}`}
              title={c}
              style={{ backgroundColor: c }}
              className={`w-5 h-5 rounded-full flex items-center justify-center cursor-pointer transition shrink-0 ${
                selected
                  ? 'ring-2 ring-offset-2 ring-[#007aff] dark:ring-offset-zinc-900 scale-105'
                  : 'opacity-80 hover:opacity-100 hover:scale-105'
              }`}
            >
              {selected && <Check className="w-3 h-3 text-white drop-shadow-2xs" />}
            </button>
          );
        })}

        {/* Rainbow color wheel trigger backed by native color picker */}
        <label
          title="打开自定义颜色盘"
          className={`relative w-5 h-5 rounded-full cursor-pointer shrink-0 flex items-center justify-center transition ${
            isCustomColor
              ? 'ring-2 ring-offset-2 ring-[#007aff] dark:ring-offset-zinc-900 scale-105'
              : 'hover:scale-105'
          }`}
          style={{
            background: isCustomColor
              ? normalizedValue
              : 'conic-gradient(from 0deg, #ff3b30, #ff9500, #ffcc00, #34c759, #00c7be, #007aff, #af52de, #ff2d55, #ff3b30)',
          }}
        >
          {isCustomColor ? (
            <Pipette className="w-2.5 h-2.5 text-white drop-shadow-2xs pointer-events-none" />
          ) : (
            <span className="w-2 h-2 rounded-full bg-white dark:bg-zinc-900 pointer-events-none" />
          )}
          <input
            type="color"
            aria-label="自定义颜色盘"
            value={normalizedValue}
            onChange={(e) => commitDebounced(e.target.value)}
            onBlur={(e) => commitImmediately(e.target.value)}
            className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
          />
        </label>

        {/* Compact HEX input */}
        <div className="inline-flex items-center gap-1 h-6 pl-1 pr-1.5 rounded-md border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-800 ml-0.5">
          <span
            className="w-3 h-3 rounded-sm shrink-0 border border-black/10 dark:border-white/15"
            style={{ backgroundColor: normalizedValue }}
          />
          <input
            type="text"
            aria-label="自定义颜色代码"
            value={hexDraft}
            maxLength={7}
            spellCheck={false}
            onChange={(e) => {
              const next = e.target.value;
              setHexDraft(next);
              const candidate = next.trim().startsWith('#')
                ? next.trim()
                : `#${next.trim()}`;
              if (HEX_COLOR_RE.test(candidate)) {
                commitDebounced(candidate);
              }
            }}
            onBlur={handleHexDraftCommit}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleHexDraftCommit();
              }
            }}
            className="w-[58px] bg-transparent font-mono text-[10.5px] leading-none text-zinc-700 dark:text-zinc-200 focus:outline-none"
          />
        </div>
      </div>

      {hint && <p className="text-[10.5px] text-zinc-400 dark:text-zinc-500">{hint}</p>}
    </div>
  );
}
