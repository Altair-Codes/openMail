import type { AiProviderId } from '../types/mail';

export interface AiProviderPreset {
  id: AiProviderId;
  name: string;
  shortName: string;
  badgeColor: string;
  defaultBaseUrl: string;
  defaultModel: string;
  suggestedModels: string[];
  apiKeyUrl: string;
  regionHint: string;
  recommendDirect: boolean;
}

export const AI_PROVIDER_PRESETS: AiProviderPreset[] = [
  {
    id: 'deepseek',
    name: 'DeepSeek',
    shortName: 'DeepSeek',
    badgeColor: '#2563eb',
    defaultBaseUrl: 'https://api.deepseek.com',
    defaultModel: 'deepseek-chat',
    suggestedModels: ['deepseek-chat', 'deepseek-reasoner', 'deepseek-flash', 'deepseek-v4-pro'],
    apiKeyUrl: 'https://platform.deepseek.com/api_keys',
    regionHint: '国内官方接口，建议直连',
    recommendDirect: true,
  },
  {
    id: 'kimi',
    name: 'Kimi (Moonshot)',
    shortName: 'Kimi',
    badgeColor: '#0f172a',
    defaultBaseUrl: 'https://api.moonshot.cn/v1',
    defaultModel: 'kimi-k2.5',
    suggestedModels: ['kimi-k2.5', 'kimi-k3.1-pro', 'moonshot-v1-8k', 'moonshot-v1-32k'],
    apiKeyUrl: 'https://platform.moonshot.cn/console/api-keys',
    regionHint: '国内选 .cn，国际选 https://api.moonshot.ai/v1',
    recommendDirect: true,
  },
  {
    id: 'glm',
    name: '智谱 GLM (BigModel)',
    shortName: 'GLM',
    badgeColor: '#0284c7',
    defaultBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    defaultModel: 'glm-4.5',
    suggestedModels: ['glm-4.5', 'glm-4.7', 'glm-5', 'glm-5.3-flash'],
    apiKeyUrl: 'https://open.bigmodel.cn/usercenter/apikeys',
    regionHint: '国内官方接口，建议直连',
    recommendDirect: true,
  },
  {
    id: 'minimax',
    name: 'MiniMax',
    shortName: 'MiniMax',
    badgeColor: '#e11d48',
    defaultBaseUrl: 'https://api.minimaxi.com/v1',
    defaultModel: 'MiniMax-M3.1-Flash',
    suggestedModels: ['MiniMax-M3.1-Flash', 'MiniMax-M4', 'MiniMax-M4-Highspeed', 'MiniMax-M3'],
    apiKeyUrl: 'https://platform.minimaxi.com/user-center/basic-information/interface-key',
    regionHint: '国内选 api.minimaxi.com/v1，国际选 api.minimax.io/v1',
    recommendDirect: true,
  },
  {
    id: 'qwen',
    name: '通义千问 (DashScope)',
    shortName: 'Qwen',
    badgeColor: '#7c3aed',
    defaultBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen-plus',
    suggestedModels: ['qwen-plus', 'qwen-turbo', 'qwen-max'],
    apiKeyUrl: 'https://bailian.console.aliyun.com/',
    regionHint: '阿里云百炼 OpenAI 兼容端点，建议直连',
    recommendDirect: true,
  },
  {
    id: 'openai_custom',
    name: 'OpenAI / 自定义兼容',
    shortName: '自定义',
    badgeColor: '#10b981',
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    suggestedModels: ['gpt-4o-mini', 'gpt-4.1-mini', 'gpt-4o'],
    apiKeyUrl: 'https://platform.openai.com/api-keys',
    regionHint: '支持任意 OpenAI /chat/completions 兼容服务（海外接口可选代理）',
    recommendDirect: false,
  },
];

export const AI_COMPOSE_TONES = [
  { id: 'formal' as const, label: '正式商务' },
  { id: 'concise' as const, label: '简洁高效' },
  { id: 'friendly' as const, label: '友好亲切' },
  { id: 'english' as const, label: '英文邮件' },
  { id: 'polish' as const, label: '润色当前正文' },
];
