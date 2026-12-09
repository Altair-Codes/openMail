import { invoke } from '@tauri-apps/api/core';

export type ThemeMode = 'system' | 'light' | 'dark';

export function resolveEffectiveDark(theme: ThemeMode): boolean {
  if (theme === 'dark') return true;
  if (theme === 'light') return false;
  return (
    typeof window !== 'undefined' &&
    Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches)
  );
}

export function applyThemeDom(theme: ThemeMode): boolean {
  const isDark = resolveEffectiveDark(theme);
  if (typeof document !== 'undefined') {
    const root = document.documentElement;
    root.classList.toggle('dark', isDark);
    root.style.colorScheme = isDark ? 'dark' : 'light';
    if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
      root.classList.add('tauri-desktop');
      void invoke('window_set_theme', { theme }).catch(() => {});
    }
  }
  return isDark;
}

/**
 * 1200ms bidirectional soft-edged elliptical erosion theme transition:
 * - Light -> Dark (`to-dark`): dark theme expands elliptically from top-left (0% 0%) to bottom-right
 * - Dark -> Light (`to-light`): dark night layer recedes from bottom-right back to top-left (0% 0%)
 */
export function transitionThemeWithErosion(
  nextTheme: ThemeMode,
  commitTheme: (theme: ThemeMode) => void,
): void {
  if (typeof document === 'undefined') {
    commitTheme(nextTheme);
    return;
  }

  const prevIsDark = document.documentElement.classList.contains('dark');
  const nextIsDark = resolveEffectiveDark(nextTheme);

  if (prevIsDark === nextIsDark) {
    commitTheme(nextTheme);
    return;
  }

  const reducedMotion =
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  if (reducedMotion) {
    commitTheme(nextTheme);
    return;
  }

  const direction = nextIsDark ? 'to-dark' : 'to-light';
  const root = document.documentElement;
  root.setAttribute('data-theme-dir', direction);

  const docWithVT = document as Document & {
    startViewTransition?: (cb: () => void) => {
      finished: Promise<void>;
    };
  };

  if (typeof docWithVT.startViewTransition === 'function') {
    try {
      const vt = docWithVT.startViewTransition(() => {
        commitTheme(nextTheme);
      });
      void vt.finished.finally(() => {
        root.removeAttribute('data-theme-dir');
      });
      return;
    } catch {
      // Fallback below if view transition fails
    }
  }

  // Soft-feathered fallback veil for WebViews without View Transitions API
  const veil = document.createElement('div');
  veil.className = `openmail-theme-veil openmail-theme-veil--${direction}`;
  document.body.appendChild(veil);
  commitTheme(nextTheme);

  window.setTimeout(() => {
    veil.remove();
    root.removeAttribute('data-theme-dir');
  }, 1250);
}
