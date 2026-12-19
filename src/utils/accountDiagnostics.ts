import { invoke } from '@tauri-apps/api/core';
import { openUrl } from '@tauri-apps/plugin-opener';
import { isTauriEnvironment } from '../services/mailApi';
import type { AccountSummary } from '../types/mail';

export interface ParsedAccountDiagnosis {
  category: string;
  summary: string;
  rawError: string | null;
  severity: 'auth' | 'offline' | 'reconnecting' | 'ok';
}

export async function openExternalUrl(url: string): Promise<void> {
  if (isTauriEnvironment()) {
    try {
      await openUrl(url);
      return;
    } catch {
      await invoke<void>('app_open_external_url', { url });
      return;
    }
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

function inferFromRawText(
  account: AccountSummary,
  raw: string,
  severity: 'auth' | 'offline' | 'reconnecting',
): ParsedAccountDiagnosis {
  const low = raw.toLowerCase();

  if (low.includes('unsafe login')) {
    return {
      category: '网易安全限制 (Unsafe Login)',
      summary:
        '网易服务器拦截了当前登录，请确认网页端已开启 IMAP 服务并使用客户端授权码而非登录密码',
      rawError: raw || null,
      severity: 'auth',
    };
  }

  if (
    low.includes('invalid_grant') ||
    low.includes('refresh_token') ||
    low.includes('oauth client id')
  ) {
    return {
      category: 'Google OAuth 授权失效',
      summary: 'Google 授权令牌已过期或被吊销，请右键编辑账号重新发起 OAuth 2.0 授权',
      rawError: raw || null,
      severity: 'auth',
    };
  }

  if (
    low.includes('auth_rejected') ||
    low.includes('authenticationfailed') ||
    low.includes('invalid credentials') ||
    low.includes('login failed') ||
    low.includes('535') ||
    low.includes('授权码')
  ) {
    return {
      category: '账号或授权码错误',
      summary:
        account.provider === 'gmail'
          ? '请确认已开启两步验证并填入 16 位应用专用密码（非登录密码）'
          : '请核对邮箱地址与客户端授权码/应用专用密码是否正确',
      rawError: raw || null,
      severity: 'auth',
    };
  }

  if (
    account.proxyUrl &&
    (low.includes('connection refused') ||
      low.includes('代理连接失败') ||
      low.includes('os error 61') ||
      low.includes('10061'))
  ) {
    return {
      category: '代理端口未开启',
      summary: `无法连接配置的代理 ${account.proxyUrl}，请检查代理软件是否启动或清空代理改为直连`,
      rawError: raw || null,
      severity: 'offline',
    };
  }

  if (
    low.includes('failed to lookup') ||
    low.includes('nodename nor servname') ||
    low.includes('dns')
  ) {
    return {
      category: '网络断开或域名解析失败',
      summary: `无法解析服务器 ${account.imapHost}，请检查本机网络或核对服务器地址`,
      rawError: raw || null,
      severity: 'offline',
    };
  }

  if (low.includes('tls') || low.includes('ssl') || low.includes('handshake')) {
    return {
      category: 'TLS 握手失败或端口不匹配',
      summary: `与 ${account.imapHost}:${account.imapPort} 建立加密连接失败，请核对端口与代理设置`,
      rawError: raw || null,
      severity: 'offline',
    };
  }

  if (low.includes('timed out') || low.includes('超时') || low.includes('unreachable')) {
    return {
      category:
        account.provider === 'gmail' && !account.proxyUrl
          ? '网络连接超时 (建议配置代理)'
          : '网络连接超时',
      summary:
        account.provider === 'gmail' && !account.proxyUrl
          ? '直连 Gmail 超时，国内网络建议配置 SOCKS5/HTTP 独立代理或开启系统 TUN 模式'
          : `连接 ${account.imapHost}:${account.imapPort} 超时，请检查网络、代理或端口配置`,
      rawError: raw || null,
      severity,
    };
  }

  if (severity === 'auth') {
    return {
      category: '需要重新授权或核对密码',
      summary: raw || '请右键编辑账号，核对邮箱地址与客户端授权码',
      rawError: raw || null,
      severity: 'auth',
    };
  }

  return {
    category:
      account.provider === 'gmail' && !account.proxyUrl
        ? '连接异常（可能缺少代理）'
        : '连接异常，建议核对配置与代理',
    summary:
      raw ||
      `无法连接到 ${account.imapHost}:${account.imapPort}，请右键编辑核对服务器、端口、代理与授权码`,
    rawError: raw || null,
    severity,
  };
}

export function parseAccountDiagnosis(
  account: AccountSummary,
): ParsedAccountDiagnosis | null {
  const detail = (account.statusDetail ?? '').trim();

  if (account.syncStatus === 'online' || account.syncStatus === 'syncing' || account.syncStatus === 'idle') {
    return {
      category: account.syncStatus === 'online' ? '连接正常' : '同步中',
      summary: detail || 'IMAP IDLE 连接正常',
      rawError: null,
      severity: 'ok',
    };
  }

  const severity: 'auth' | 'offline' | 'reconnecting' =
    account.syncStatus === 'auth_error'
      ? 'auth'
      : account.syncStatus === 'reconnecting'
        ? 'reconnecting'
        : 'offline';

  // Match structured backend format: 【分类】说明（...原始错误：xxx）
  const structuredMatch = detail.match(/^【([^】]+)】([\s\S]*)$/);
  if (structuredMatch) {
    const category = structuredMatch[1].trim();
    const rest = structuredMatch[2].trim();
    const rawSplit = rest.match(/^(.*?)（(?:每\s*\d+s\s*心跳检测恢复\s*·\s*|2s\s*后自动重连\s*·\s*)?原始错误：([\s\S]*)）$/);
    if (rawSplit) {
      return {
        category,
        summary: rawSplit[1].trim(),
        rawError: rawSplit[2].trim() || null,
        severity,
      };
    }
    return {
      category,
      summary: rest,
      rawError: null,
      severity,
    };
  }

  return inferFromRawText(account, detail, severity);
}
