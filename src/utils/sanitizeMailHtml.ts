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

export function buildMailImgProxyUrl(remoteUrl: string, accountId: string): string {
  const qs = `url=${encodeURIComponent(remoteUrl)}&account_id=${encodeURIComponent(accountId)}`;
  // Tauri 2 custom scheme mapping: macOS/WKWebView uses mail-img://, Windows WebView2 maps custom schemes to http://<scheme>.localhost
  return isWindowsRuntime()
    ? `http://mail-img.localhost/fetch?${qs}`
    : `mail-img://fetch?${qs}`;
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
  return cssText.replace(/url\((['"]?)\s*https?:\/\/[^)]+\1\)/gi, 'none');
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

  // Strip external CSS url() references to prevent silent IP leakage; normalize dark mode contrast
  doc.querySelectorAll('[style]').forEach((el) => {
    let style = el.getAttribute('style') ?? '';
    if (/https?:\/\//i.test(style)) {
      style = stripRemoteCssUrls(style);
    }
    if (darkMode && !/background/i.test(style) && /(^|;)\s*color\s*:/i.test(style)) {
      style = style.replace(/(^|;)\s*color\s*:[^;]+;?/gi, '$1');
    }
    el.setAttribute('style', style);
  });
  doc.querySelectorAll('style').forEach((styleTag) => {
    if (styleTag.textContent && /https?:\/\//i.test(styleTag.textContent)) {
      styleTag.textContent = stripRemoteCssUrls(styleTag.textContent);
    }
  });

  // Ensure external links open safely without navigating parent frame
  doc.querySelectorAll('a[href]').forEach((anchor) => {
    const href = anchor.getAttribute('href') ?? '';
    if (!/^https?:\/\/|^mailto:/i.test(href)) {
      anchor.removeAttribute('href');
    } else {
      anchor.setAttribute('target', '_blank');
      anchor.setAttribute('rel', 'noopener noreferrer');
    }
  });

  // Intercept remote images & tracking pixels
  doc.querySelectorAll('img').forEach((img) => {
    const src = img.getAttribute('src')?.trim() ?? '';
    if (!/^https?:\/\//i.test(src)) {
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
      img.removeAttribute('src');
      img.setAttribute('data-blocked-remote', '1');
      if (isTracker) {
        img.setAttribute('style', 'display:none !important;width:0;height:0;');
      } else {
        const alt = img.getAttribute('alt') || '远程图片已拦截（点击上方按钮经本地隐私代理加载）';
        img.setAttribute('alt', alt);
        img.setAttribute(
          'style',
          'display:inline-flex;min-width:180px;min-height:40px;padding:8px 12px;border:1px dashed #94a3b8;border-radius:8px;font-size:12px;color:#64748b;background:rgba(148,163,184,0.08);',
        );
      }
    } else if (demoMode && src.includes('.invalid/')) {
      // Demo sandbox inline safe SVG preview when proxy-loaded in offline demo mode
      const safeSvg = encodeURIComponent(
        `<svg xmlns="http://www.w3.org/2000/svg" width="520" height="140"><rect width="100%" height="100%" rx="12" fill="#e0f2fe"/><text x="24" y="64" font-family="sans-serif" font-size="16" fill="#0369a1">已通过 mail-img:// 本地隐私代理安全渲染</text><text x="24" y="94" font-family="sans-serif" font-size="12" fill="#0284c7">已剥离 Referer / Cookie / 真实 UA</text></svg>`,
      );
      img.setAttribute('src', `data:image/svg+xml;charset=utf-8,${safeSvg}`);
    } else {
      img.setAttribute('src', buildMailImgProxyUrl(src, accountId));
    }
  });

  const csp =
    "default-src 'none'; style-src 'unsafe-inline'; img-src data: cid: mail-img: http://mail-img.localhost;";

  const themeCss = darkMode
    ? `html, body { background: #09090b; color: #e4e4e7; } a { color: #60a5fa; } blockquote { color: #a1a1aa; border-color: #3f3f46 !important; } code { background: rgba(255,255,255,0.08); padding: 1px 4px; border-radius: 4px; } table td, table th { border-color: #3f3f46 !important; background: rgba(255,255,255,0.03) !important; color: #e4e4e7 !important; }`
    : `html, body { background: transparent; color: #1f2937; } a { color: #2563eb; }`;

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
