import type {
  TranslateEngine,
  TranslateTargetLang,
} from '../storage/readerStateStore';

export interface TtsVoiceOption {
  id: string;
  label: string;
  lang: string;
}

export const AZURE_TTS_VOICES: TtsVoiceOption[] = [
  { id: 'zh-CN-XiaoxiaoNeural', label: '晓晓（中文女声 · 温和自然）', lang: 'zh-CN' },
  { id: 'zh-CN-YunxiNeural', label: '云希（中文男声 · 阳光叙述）', lang: 'zh-CN' },
  { id: 'zh-CN-YunjianNeural', label: '云健（中文男声 · 沉稳播讲）', lang: 'zh-CN' },
  { id: 'zh-CN-XiaoyiNeural', label: '晓伊（中文女声 · 清晰轻快）', lang: 'zh-CN' },
  { id: 'zh-CN-YunyangNeural', label: '云扬（中文男声 · 专业朗读）', lang: 'zh-CN' },
  { id: 'zh-TW-HsiaoChenNeural', label: '曉臻（繁體女声）', lang: 'zh-TW' },
  { id: 'en-US-AriaNeural', label: 'Aria（English Female）', lang: 'en-US' },
  { id: 'en-US-GuyNeural', label: 'Guy（English Male）', lang: 'en-US' },
  { id: 'ja-JP-NanamiNeural', label: 'Nanami（日本語）', lang: 'ja-JP' },
];

export const OPENAI_TTS_VOICES: TtsVoiceOption[] = [
  { id: 'alloy', label: 'Alloy（中性清晰）', lang: 'multi' },
  { id: 'nova', label: 'Nova（温和女声）', lang: 'multi' },
  { id: 'shimmer', label: 'Shimmer（柔和女声）', lang: 'multi' },
  { id: 'onyx', label: 'Onyx（低沉男声）', lang: 'multi' },
  { id: 'echo', label: 'Echo（自然男声）', lang: 'multi' },
];

export interface TtsServerStatus {
  azure: boolean;
  openai: boolean;
}

export interface TranslateServerStatus {
  google: boolean;
  googleOfficial: boolean;
  ai: boolean;
}

export interface WebSearchResultItem {
  id: string;
  title: string;
  url: string;
  hostname: string;
  snippet: string;
  publishedAt: string | null;
}

export async function fetchTtsStatus(): Promise<TtsServerStatus> {
  try {
    const res = await fetch('/api/tts', { method: 'GET' });
    if (!res.ok) return { azure: false, openai: false };
    const data = (await res.json()) as { providers?: Partial<TtsServerStatus> };
    return {
      azure: Boolean(data.providers?.azure),
      openai: Boolean(data.providers?.openai),
    };
  } catch {
    return { azure: false, openai: false };
  }
}

export async function synthesizeServerTts(params: {
  provider: 'azure' | 'openai';
  text: string;
  voice: string;
  rate: number;
  signal?: AbortSignal;
}): Promise<Blob> {
  const res = await fetch('/api/tts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      provider: params.provider,
      text: params.text,
      voice: params.voice,
      rate: params.rate,
    }),
    signal: params.signal,
  });

  if (!res.ok) {
    let message = `语音合成失败（HTTP ${res.status}）`;
    try {
      const payload = (await res.json()) as { error?: string };
      if (payload?.error) message = payload.error;
    } catch {
      // ignore json parse failure
    }
    throw new Error(message);
  }

  return res.blob();
}

export async function fetchTranslateStatus(): Promise<TranslateServerStatus> {
  try {
    const res = await fetch('/api/translate', { method: 'GET' });
    if (!res.ok) return { google: true, googleOfficial: false, ai: false };
    const data = (await res.json()) as { engines?: Partial<TranslateServerStatus> };
    return {
      google: data.engines?.google !== false,
      googleOfficial: Boolean(data.engines?.googleOfficial),
      ai: Boolean(data.engines?.ai),
    };
  } catch {
    return { google: true, googleOfficial: false, ai: false };
  }
}

export async function translateText(params: {
  text: string;
  engine: TranslateEngine;
  targetLang: TranslateTargetLang;
  signal?: AbortSignal;
}): Promise<{ translatedText: string; providerUsed: string }> {
  const res = await fetch('/api/translate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      text: params.text,
      engine: params.engine,
      targetLang: params.targetLang,
    }),
    signal: params.signal,
  });

  const payload = (await res.json().catch(() => null)) as {
    ok?: boolean;
    translatedText?: string;
    providerUsed?: string;
    error?: string;
  } | null;

  if (!res.ok || !payload?.ok || !payload.translatedText) {
    throw new Error(payload?.error || `翻译请求失败（HTTP ${res.status}）`);
  }

  return {
    translatedText: payload.translatedText,
    providerUsed: payload.providerUsed || params.engine,
  };
}

export async function searchWebWide(
  query: string,
  options: { limit?: number; signal?: AbortSignal } = {},
): Promise<WebSearchResultItem[]> {
  const q = query.trim();
  if (!q) return [];
  const limit = options.limit ?? 10;
  const res = await fetch(
    `/api/search/web?q=${encodeURIComponent(q)}&limit=${limit}`,
    {
      method: 'GET',
      signal: options.signal,
    },
  );
  const payload = (await res.json().catch(() => null)) as {
    ok?: boolean;
    results?: WebSearchResultItem[];
    error?: string;
  } | null;

  if (!res.ok || !payload?.ok) {
    throw new Error(payload?.error || `全网搜索失败（HTTP ${res.status}）`);
  }
  return Array.isArray(payload.results) ? payload.results : [];
}
