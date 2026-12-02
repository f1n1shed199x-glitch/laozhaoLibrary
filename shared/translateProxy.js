/**
 * Unified Server-Side Translation Proxy (shared/translateProxy.js)
 * Supports:
 * 1. engine = 'google' (Default Fast Translate):
 *    - Official Google Cloud Translate v2 if GOOGLE_TRANSLATE_API_KEY is set
 *    - Automatic fallback to Google public translate endpoint -> MyMemory public API
 * 2. engine = 'ai' (Literary / Context-Aware AI Translate):
 *    - OpenAI-compatible /chat/completions if OPENAI_API_KEY is set
 *      (works with OpenAI, DeepSeek, SiliconFlow, OpenRouter, or Gemini OpenAI-compatible endpoint)
 *    - Gemini API (@google/genai, gemini-3.1-flash-lite) if GEMINI_API_KEY is set
 */

import { GoogleGenAI } from '@google/genai';

const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
};

const ALLOWED_TARGET_LANGS = new Map([
  ['zh-CN', { label: '简体中文', myMemory: 'zh-CN' }],
  ['zh-TW', { label: '繁體中文', myMemory: 'zh-TW' }],
  ['en', { label: 'English', myMemory: 'en' }],
  ['ja', { label: '日本語', myMemory: 'ja' }],
]);

const MAX_TRANSLATE_CHARS = 2400;

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: JSON_HEADERS,
  });
}

function guessSourceLangForMyMemory(text, targetLang) {
  const hasCjk = /[\u4e00-\u9fff]/.test(text);
  if (hasCjk) {
    return targetLang.startsWith('zh') ? 'en' : 'zh-CN';
  }
  const hasJapanese = /[\u3040-\u30ff]/.test(text);
  if (hasJapanese) return 'ja';
  return 'en';
}

async function translateViaGoogleChain(text, targetLang, env, signal) {
  const officialKey = (env.GOOGLE_TRANSLATE_API_KEY || '').trim();

  // 1. Official Google Cloud Translation v2 API
  if (officialKey) {
    const res = await fetch(
      `https://translation.googleapis.com/language/translate/v2?key=${encodeURIComponent(officialKey)}`,
      {
        method: 'POST',
        signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          q: text,
          target: targetLang,
          format: 'text',
        }),
      },
    );
    if (res.ok) {
      const data = await res.json();
      const translated = data?.data?.translations?.[0]?.translatedText;
      if (translated) {
        return { translatedText: translated, providerUsed: 'google-official' };
      }
    }
  }

  // 2. Google lightweight public translate endpoint (works reliably on many Cloudflare POPs)
  try {
    const gUrl = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(targetLang)}&dt=t&q=${encodeURIComponent(text)}`;
    const res = await fetch(gUrl, {
      method: 'GET',
      signal,
      headers: {
        'user-agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
      },
    });
    if (res.ok) {
      const ct = res.headers.get('content-type') || '';
      if (ct.includes('json') || ct.includes('javascript')) {
        const data = await res.json();
        if (Array.isArray(data?.[0])) {
          const translated = data[0]
            .map((seg) => (Array.isArray(seg) ? seg[0] : ''))
            .join('')
            .trim();
          if (translated) {
            return { translatedText: translated, providerUsed: 'google-web' };
          }
        }
      }
    }
  } catch {
    // Fall through to MyMemory
  }

  // 3. MyMemory public fallback (zero-key reliable backup)
  const targetMeta = ALLOWED_TARGET_LANGS.get(targetLang) || {
    myMemory: 'zh-CN',
  };
  const srcLang = guessSourceLangForMyMemory(text, targetLang);
  const mmUrl = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text.slice(0, 500))}&langpair=${encodeURIComponent(`${srcLang}|${targetMeta.myMemory}`)}`;
  const mmRes = await fetch(mmUrl, { method: 'GET', signal });
  if (mmRes.ok) {
    const mmJson = await mmRes.json();
    const translated = mmJson?.responseData?.translatedText;
    if (translated && typeof translated === 'string') {
      return { translatedText: translated.trim(), providerUsed: 'mymemory-fallback' };
    }
  }

  throw new Error('Google 翻译服务暂时限流，请在环境变量中配置 GOOGLE_TRANSLATE_API_KEY 或切换到 AI 精译。');
}

async function translateViaAi(text, targetLang, env, signal) {
  const targetLabel = ALLOWED_TARGET_LANGS.get(targetLang)?.label || '简体中文';
  const systemPrompt = `You are a professional literary translator for an e-book reader. Translate the user's text faithfully and naturally into ${targetLabel}. Preserve paragraph breaks and tone. Return ONLY the translated text without explanations or quotes.`;

  const openaiKey = (env.OPENAI_API_KEY || '').trim();
  const openaiBase = (env.OPENAI_BASE_URL || 'https://api.openai.com/v1')
    .trim()
    .replace(/\/+$/, '');
  const openaiModel = (env.OPENAI_MODEL || 'gemini-3.1-flash-lite').trim();

  // 1. OpenAI-compatible API (OpenAI / DeepSeek / SiliconFlow / OpenRouter / Gemini OpenAI-compat)
  if (openaiKey) {
    const res = await fetch(`${openaiBase}/chat/completions`, {
      method: 'POST',
      signal,
      headers: {
        Authorization: `Bearer ${openaiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: openaiModel,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: text },
        ],
      }),
    });

    if (!res.ok) {
      throw new Error(`OpenAI 兼容翻译接口返回异常（HTTP ${res.status}）。`);
    }
    const data = await res.json();
    const content = data?.choices?.[0]?.message?.content?.trim();
    if (!content) {
      throw new Error('AI 翻译接口未返回有效译文。');
    }
    return {
      translatedText: content,
      providerUsed: `openai-compat (${openaiModel})`,
    };
  }

  // 2. Server-side Gemini API via @google/genai (default: gemini-3.1-flash-lite)
  const geminiKey = (env.GEMINI_API_KEY || '').trim();
  if (geminiKey) {
    const modelName = (env.GEMINI_TRANSLATE_MODEL || 'gemini-3.1-flash-lite').trim();
    const ai = new GoogleGenAI({
      apiKey: geminiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
    const response = await ai.models.generateContent({
      model: modelName,
      contents: text,
      config: {
        systemInstruction: systemPrompt,
      },
    });
    const out = (response.text || '').trim();
    if (!out) {
      throw new Error('Gemini 未返回有效译文。');
    }
    return {
      translatedText: out,
      providerUsed: `gemini (${modelName})`,
    };
  }

  throw new Error(
    '尚未配置 AI 翻译密钥（请在 Cloudflare Pages 环境变量中配置 OPENAI_API_KEY 或 GEMINI_API_KEY）。可先切换「Google 快速翻译」。',
  );
}

export async function handleTranslateRequest(request, env = {}) {
  const method = (request.method || 'GET').toUpperCase();

  if (method === 'GET') {
    return jsonResponse({
      ok: true,
      engines: {
        google: true,
        googleOfficial: Boolean((env.GOOGLE_TRANSLATE_API_KEY || '').trim()),
        ai: Boolean(
          (env.OPENAI_API_KEY || '').trim() || (env.GEMINI_API_KEY || '').trim(),
        ),
      },
    });
  }

  if (method !== 'POST') {
    return jsonResponse(
      { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: '仅支持 POST 请求。' } },
      405,
    );
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse(
      { ok: false, error: { code: 'INVALID_JSON', message: '请求体格式错误。' } },
      400,
    );
  }

  const engine = String(body?.engine || 'google').toLowerCase();
  const targetLang = ALLOWED_TARGET_LANGS.has(body?.targetLang)
    ? body.targetLang
    : 'zh-CN';
  const text = String(body?.text || '').trim();

  if (!text) {
    return jsonResponse(
      { ok: false, error: { code: 'EMPTY_TEXT', message: '待翻译文本不能为空。' } },
      400,
    );
  }
  if (text.length > MAX_TRANSLATE_CHARS) {
    return jsonResponse(
      {
        ok: false,
        error: {
          code: 'TEXT_TOO_LONG',
          message: `单次翻译文本不能超过 ${MAX_TRANSLATE_CHARS} 字符。`,
        },
      },
      400,
    );
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 18_000);

  try {
    const result =
      engine === 'ai'
        ? await translateViaAi(text, targetLang, env, controller.signal)
        : await translateViaGoogleChain(text, targetLang, env, controller.signal);

    return jsonResponse({
      ok: true,
      translatedText: result.translatedText,
      providerUsed: result.providerUsed,
      targetLang,
    });
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return jsonResponse(
      {
        ok: false,
        error: {
          code: isAbort ? 'TRANSLATE_TIMEOUT' : 'TRANSLATE_ERROR',
          message: isAbort
            ? '翻译请求超时，请重试。'
            : err instanceof Error
              ? err.message
              : '翻译失败，请稍后重试。',
        },
      },
      isAbort ? 504 : 502,
    );
  } finally {
    clearTimeout(timer);
  }
}
