/**
 * Unified Server-Side TTS Proxy (shared/ttsProxy.js)
 * Supports:
 * 1. Azure Speech TTS (Official free tier: 500,000 neural chars/month)
 *    Env: AZURE_SPEECH_KEY, AZURE_SPEECH_REGION (e.g. eastasia / southeastasia / eastus)
 * 2. OpenAI-compatible /v1/audio/speech (OpenAI, Fish Audio, SiliconFlow, self-hosted Kokoro/Edge gateway)
 *    Env: TTS_OPENAI_API_KEY (or OPENAI_API_KEY), TTS_OPENAI_BASE_URL (or OPENAI_BASE_URL), TTS_OPENAI_MODEL
 *
 * Security:
 * - Keys are read strictly from server-side env vars — NEVER exposed to frontend.
 * - Strict SSML XML escaping and allowlisted region/voice formats prevent injection/SSRF.
 */

const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
};

const SAFE_REGION_RE = /^[a-z0-9-]{2,32}$/;
const SAFE_VOICE_RE = /^[a-zA-Z0-9_-]{2,64}$/;
const MAX_TTS_CHARS = 1800;

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: JSON_HEADERS,
  });
}

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function inferLangFromAzureVoice(voice) {
  const m = String(voice || '').match(/^([a-z]{2,3}-[A-Z]{2})/);
  return m ? m[1] : 'zh-CN';
}

function rateToAzurePercent(rate) {
  const clamped = Math.max(0.5, Math.min(2.0, Number(rate) || 1));
  const pct = Math.round((clamped - 1) * 100);
  return `${pct >= 0 ? '+' : ''}${pct}%`;
}

export async function handleTtsRequest(request, env = {}) {
  const method = (request.method || 'GET').toUpperCase();

  const azureKey = (env.AZURE_SPEECH_KEY || '').trim();
  const azureRegion = (env.AZURE_SPEECH_REGION || '').trim().toLowerCase();
  const openaiKey = (env.TTS_OPENAI_API_KEY || env.OPENAI_API_KEY || '').trim();
  const openaiBase = (
    env.TTS_OPENAI_BASE_URL ||
    env.OPENAI_BASE_URL ||
    'https://api.openai.com/v1'
  )
    .trim()
    .replace(/\/+$/, '');
  const openaiModel = (env.TTS_OPENAI_MODEL || 'tts-1').trim();

  // Status endpoint (never returns secrets)
  if (method === 'GET') {
    return jsonResponse({
      ok: true,
      providers: {
        azure: Boolean(azureKey && azureRegion && SAFE_REGION_RE.test(azureRegion)),
        openai: Boolean(openaiKey),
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

  const provider = String(body?.provider || 'azure').toLowerCase();
  const text = String(body?.text || '').trim();
  const voice = String(body?.voice || '').trim();
  const rate = Math.max(0.5, Math.min(2.0, Number(body?.rate) || 1));

  if (!text) {
    return jsonResponse(
      { ok: false, error: { code: 'EMPTY_TEXT', message: '朗读文本不能为空。' } },
      400,
    );
  }
  if (text.length > MAX_TTS_CHARS) {
    return jsonResponse(
      {
        ok: false,
        error: {
          code: 'TEXT_TOO_LONG',
          message: `单次合成文本不能超过 ${MAX_TTS_CHARS} 字符。`,
        },
      },
      400,
    );
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 18_000);

  try {
    if (provider === 'azure') {
      if (!azureKey || !azureRegion || !SAFE_REGION_RE.test(azureRegion)) {
        return jsonResponse(
          {
            ok: false,
            error: {
              code: 'AZURE_NOT_CONFIGURED',
              message:
                '尚未在 Cloudflare Pages 环境变量中配置 AZURE_SPEECH_KEY 与 AZURE_SPEECH_REGION。可先切换「浏览器原生语音」立即体验。',
            },
          },
          503,
        );
      }

      const safeVoice =
        voice && SAFE_VOICE_RE.test(voice) ? voice : 'zh-CN-XiaoxiaoNeural';
      const xmlLang = inferLangFromAzureVoice(safeVoice);
      const ssml = `<speak version="1.0" xml:lang="${xmlLang}"><voice name="${safeVoice}"><prosody rate="${rateToAzurePercent(rate)}">${escapeXml(text)}</prosody></voice></speak>`;

      const azureUrl = `https://${azureRegion}.tts.speech.microsoft.com/cognitiveservices/v1`;
      const upstream = await fetch(azureUrl, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Ocp-Apim-Subscription-Key': azureKey,
          'Content-Type': 'application/ssml+xml',
          'X-Microsoft-OutputFormat': 'audio-24khz-48kbitrate-mono-mp3',
          'User-Agent': 'PersonalDigitalLibraryReader',
        },
        body: ssml,
      });

      if (!upstream.ok) {
        const errHint =
          upstream.status === 401 || upstream.status === 403
            ? 'Azure Speech 密钥或区域（AZURE_SPEECH_REGION）无效，请核对环境变量。'
            : upstream.status === 429
              ? 'Azure Speech 请求过快或已达本月免费额度上限。'
              : `Azure Speech 服务异常（HTTP ${upstream.status}）。`;
        return jsonResponse(
          { ok: false, error: { code: `AZURE_HTTP_${upstream.status}`, message: errHint } },
          upstream.status === 429 ? 429 : 502,
        );
      }

      const audioBuf = await upstream.arrayBuffer();
      return new Response(audioBuf, {
        status: 200,
        headers: {
          'content-type': 'audio/mpeg',
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        },
      });
    }

    if (provider === 'openai') {
      if (!openaiKey) {
        return jsonResponse(
          {
            ok: false,
            error: {
              code: 'OPENAI_TTS_NOT_CONFIGURED',
              message:
                '尚未配置 TTS_OPENAI_API_KEY（或 OPENAI_API_KEY）环境变量。',
            },
          },
          503,
        );
      }

      let parsedBase;
      try {
        parsedBase = new URL(openaiBase);
        if (parsedBase.protocol !== 'https:' && parsedBase.protocol !== 'http:') {
          throw new Error('bad protocol');
        }
      } catch {
        return jsonResponse(
          {
            ok: false,
            error: { code: 'INVALID_TTS_BASE_URL', message: 'TTS 接口地址配置无效。' },
          },
          500,
        );
      }

      const safeVoice =
        voice && SAFE_VOICE_RE.test(voice) ? voice : 'alloy';
      const upstream = await fetch(`${openaiBase}/audio/speech`, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${openaiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: openaiModel,
          input: text,
          voice: safeVoice,
          speed: rate,
          response_format: 'mp3',
        }),
      });

      if (!upstream.ok) {
        return jsonResponse(
          {
            ok: false,
            error: {
              code: `OPENAI_TTS_HTTP_${upstream.status}`,
              message: `OpenAI 兼容 TTS 接口调用失败（HTTP ${upstream.status}）。`,
            },
          },
          upstream.status === 429 ? 429 : 502,
        );
      }

      const audioBuf = await upstream.arrayBuffer();
      return new Response(audioBuf, {
        status: 200,
        headers: {
          'content-type': upstream.headers.get('content-type') || 'audio/mpeg',
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        },
      });
    }

    return jsonResponse(
      { ok: false, error: { code: 'UNKNOWN_PROVIDER', message: '不支持的语音引擎。' } },
      400,
    );
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return jsonResponse(
      {
        ok: false,
        error: {
          code: isAbort ? 'TTS_TIMEOUT' : 'TTS_ERROR',
          message: isAbort ? '语音合成超时，请重试。' : '语音合成请求失败。',
        },
      },
      isAbort ? 504 : 502,
    );
  } finally {
    clearTimeout(timer);
  }
}
