import DOMPurify from 'dompurify';

export interface SanitizedEmailResult {
  srcDoc: string;
  blockedRemoteCount: number;
  blockedTrackerCount: number;
  hasRemoteContent: boolean;
}

export function isWindowsRuntime(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Windows/i.test(navigator.userAgent);
}

function hasTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export function buildMailImgProxyUrl(remoteUrl: string, accountId: string): string {
  const qs = `url=${encodeURIComponent(remoteUrl)}&account_id=${encodeURIComponent(accountId)}`;
  // Tauri 2 custom scheme mapping: macOS/WKWebView uses mail-img://, Windows WebView2 maps custom schemes to http://<scheme>.localhost
  return isWindowsRuntime()
    ? `http://mail-img.localhost/fetch?${qs}`
    : `mail-img://fetch?${qs}`;
}

function normalizeRemoteUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('//')) return `https:${trimmed}`;
  return /^https?:\/\//i.test(trimmed) ? trimmed : null;
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function buildBlockedPlaceholderSvg(label: string, darkMode: boolean): string {
  const cleanLabel = label.trim().slice(0, 18);
  const text = cleanLabel
    ? `已拦截远程图片 · ${cleanLabel}`
    : '已拦截远程图片（点上方代理加载）';
  const bg = darkMode ? '#18181b' : '#f8fafc';
  const stroke = darkMode ? '#3f3f46' : '#cbd5e1';
  const fg = darkMode ? '#a1a1aa' : '#64748b';
  const accent = darkMode ? '#38bdf8' : '#0284c7';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="248" height="36" viewBox="0 0 248 36"><rect x="0.5" y="0.5" width="247" height="35" rx="8" fill="${bg}" stroke="${stroke}" stroke-dasharray="4 3"/><path d="M18 11l6 2.5v4c0 3.7-2.6 7-6 8-3.4-1-6-4.3-6-8v-4l6-2.5z" fill="none" stroke="${accent}" stroke-width="1.5"/><text x="32" y="22" font-family="-apple-system,Segoe UI,PingFang SC,sans-serif" font-size="11.5" fill="${fg}">${escapeXml(text)}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function isLikelyTrackerPixel(img: HTMLImageElement): boolean {
  const widthAttr = img.getAttribute('width');
  const heightAttr = img.getAttribute('height');
  const w = widthAttr !== null ? Number.parseInt(widthAttr, 10) : NaN;
  const h = heightAttr !== null ? Number.parseInt(heightAttr, 10) : NaN;

  if ((!Number.isNaN(w) && w <= 1) || (!Number.isNaN(h) && h <= 1)) {
    return true;
  }

  const style = (img.getAttribute('style') ?? '').toLowerCase();
  if (
    /width\s*:\s*[01]px/.test(style) ||
    /height\s*:\s*[01]px/.test(style) ||
    /display\s*:\s*none/.test(style) ||
    /visibility\s*:\s*hidden/.test(style)
  ) {
    return true;
  }

  const src = (img.getAttribute('src') ?? '').toLowerCase();
  return /pixel|track|beacon|open\.gif|1x1/.test(src);
}

function stripRemoteCssUrls(cssText: string): string {
  return cssText.replace(/url\((['"]?)\s*(?:https?:)?\/\/[^)]+\1\)/gi, 'none');
}

function rewriteRemoteCssUrls(
  cssText: string,
  accountId: string,
  directBrowserDemo: boolean,
): string {
  return cssText.replace(
    /url\((['"]?)\s*((?:https?:)?\/\/[^)'"\s]+)\s*\1\)/gi,
    (_m, _quote, rawUrl: string) => {
      const normalized = normalizeRemoteUrl(rawUrl);
      if (!normalized) return 'none';
      if (normalized.includes('.invalid/')) return 'none';
      const resolved = directBrowserDemo ? normalized : buildMailImgProxyUrl(normalized, accountId);
      return `url("${resolved}")`;
    },
  );
}

export function prepareMailHtmlForIframe(options: {
  rawHtml: string;
  plainTextFallback: string;
  accountId: string;
  allowRemoteImages: boolean;
  darkMode: boolean;
  demoMode?: boolean;
}): SanitizedEmailResult {
  const { rawHtml, plainTextFallback, accountId, allowRemoteImages, darkMode, demoMode } = options;

  const sourceHtml =
    rawHtml && rawHtml.trim().length > 0
      ? rawHtml
      : `<pre style="white-space:pre-wrap;font-family:inherit;">${escapeHtml(plainTextFallback)}</pre>`;

  const cleanHtml = DOMPurify.sanitize(sourceHtml, {
    FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'form', 'input', 'button', 'meta', 'link', 'base'],
    FORBID_ATTR: ['onerror', 'onload', 'onclick', 'onmouseover', 'onfocus', 'srcset'],
    ALLOW_DATA_ATTR: false,
  });

  const parser = new DOMParser();
  const doc = parser.parseFromString(cleanHtml, 'text/html');

  let blockedRemoteCount = 0;
  let blockedTrackerCount = 0;
  let hasRemoteContent = false;
  const directBrowserDemo = Boolean(demoMode && !hasTauriRuntime());

  // Rewrite or strip external CSS url() references; normalize dark mode contrast
  doc.querySelectorAll('[style]').forEach((el) => {
    let style = el.getAttribute('style') ?? '';
    if (/(?:https?:)?\/\//i.test(style)) {
      if (/url\(/i.test(style)) {
        hasRemoteContent = true;
      }
      style = allowRemoteImages
        ? rewriteRemoteCssUrls(style, accountId, directBrowserDemo)
        : stripRemoteCssUrls(style);
    }
    if (darkMode && !/background/i.test(style) && /(^|;)\s*color\s*:/i.test(style)) {
      style = style.replace(/(^|;)\s*color\s*:[^;]+;?/gi, '$1');
    }
    el.setAttribute('style', style);
  });
  doc.querySelectorAll('style').forEach((styleTag) => {
    if (styleTag.textContent && /(?:https?:)?\/\//i.test(styleTag.textContent)) {
      if (/url\(/i.test(styleTag.textContent)) {
        hasRemoteContent = true;
      }
      styleTag.textContent = allowRemoteImages
        ? rewriteRemoteCssUrls(styleTag.textContent, accountId, directBrowserDemo)
        : stripRemoteCssUrls(styleTag.textContent);
    }
  });

  // Ensure external links open safely without navigating parent frame
  doc.querySelectorAll('a[href]').forEach((anchor) => {
    const rawHref = (anchor.getAttribute('href') ?? '').trim();
    const href = rawHref.startsWith('//') ? `https:${rawHref}` : rawHref;
    if (!/^https?:\/\/|^mailto:/i.test(href)) {
      anchor.removeAttribute('href');
    } else {
      anchor.setAttribute('href', href);
      anchor.setAttribute('target', '_blank');
      anchor.setAttribute('rel', 'noopener noreferrer');
    }
  });

  // Intercept remote images & tracking pixels
  doc.querySelectorAll('img').forEach((img) => {
    const rawSrc = img.getAttribute('src')?.trim() || img.getAttribute('data-src')?.trim() || '';
    const src = normalizeRemoteUrl(rawSrc);
    if (!src) {
      return;
    }
    hasRemoteContent = true;
    const isTracker = isLikelyTrackerPixel(img);
    if (isTracker) {
      blockedTrackerCount += 1;
    }

    if (!allowRemoteImages || isTracker) {
      if (!isTracker) {
        blockedRemoteCount += 1;
      }
      img.setAttribute('data-blocked-remote', '1');
      if (isTracker) {
        img.setAttribute(
          'src',
          'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7',
        );
        img.setAttribute('style', 'display:none !important;width:0;height:0;');
      } else {
        const label = img.getAttribute('alt') ?? '';
        img.removeAttribute('width');
        img.removeAttribute('height');
        img.setAttribute('src', buildBlockedPlaceholderSvg(label, darkMode));
        img.setAttribute(
          'alt',
          label || '远程图片已拦截（点击上方按钮经本地隐私代理加载）',
        );
        img.setAttribute(
          'style',
          'display:inline-block;max-width:100%;height:auto;vertical-align:middle;border-radius:8px;margin:4px 0;',
        );
      }
    } else if (demoMode && src.includes('.invalid/')) {
      // Demo sandbox inline safe SVG preview when proxy-loaded in offline demo mode
      const safeSvg = encodeURIComponent(
        `<svg xmlns="http://www.w3.org/2000/svg" width="520" height="140"><rect width="100%" height="100%" rx="12" fill="#e0f2fe"/><text x="24" y="64" font-family="sans-serif" font-size="16" fill="#0369a1">已通过 mail-img:// 本地隐私代理安全渲染</text><text x="24" y="94" font-family="sans-serif" font-size="12" fill="#0284c7">已剥离 Referer / Cookie / 真实 UA</text></svg>`,
      );
      img.setAttribute('src', `data:image/svg+xml;charset=utf-8,${safeSvg}`);
    } else if (directBrowserDemo) {
      // Pure web browser local preview fallback (browsers cannot register Tauri mail-img://)
      img.removeAttribute('data-blocked-remote');
      img.setAttribute('src', src);
      img.setAttribute('referrerpolicy', 'no-referrer');
    } else {
      img.removeAttribute('data-blocked-remote');
      img.setAttribute('src', buildMailImgProxyUrl(src, accountId));
    }
  });

  const imgSrcCsp = directBrowserDemo
    ? 'data: cid: mail-img: http://mail-img.localhost https://mail-img.localhost https: http:'
    : 'data: cid: mail-img: http://mail-img.localhost https://mail-img.localhost';
  const csp = `default-src 'none'; style-src 'unsafe-inline'; img-src ${imgSrcCsp};`;

  const themeCss = darkMode
    ? `html, body { background: #09090b; color: #e4e4e7; } a { color: #60a5fa; cursor: pointer; } blockquote { color: #a1a1aa; border-color: #3f3f46 !important; } code { background: rgba(255,255,255,0.08); padding: 1px 4px; border-radius: 4px; } table td, table th { border-color: #3f3f46 !important; background: rgba(255,255,255,0.03) !important; color: #e4e4e7 !important; }`
    : `html, body { background: transparent; color: #1f2937; } a { color: #2563eb; cursor: pointer; }`;

  const srcDoc = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta name="color-scheme" content="${darkMode ? 'dark' : 'light'}" />
<meta http-equiv="Content-Security-Policy" content="${csp}" />
<style>
  html, body {
    margin: 0;
    padding: 0;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
    font-size: 14px;
    line-height: 1.65;
    word-break: break-word;
  }
  img { max-width: 100%; height: auto; }
  ${themeCss}
</style>
</head>
<body>${doc.body.innerHTML}</body>
</html>`;

  return {
    srcDoc,
    blockedRemoteCount,
    blockedTrackerCount,
    hasRemoteContent,
  };
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
