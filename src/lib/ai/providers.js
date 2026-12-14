// AI provayderlari: Anthropic (Claude) va OpenAI. Kalit faqat serverda saqlanadi.
import { env } from '../../config/env.js';
import { AppError } from '../errors.js';

const TIMEOUT_MS = 45_000;

export function aiStatus() {
  const provider = env.AI_PROVIDER;
  if (provider === 'anthropic' && env.ANTHROPIC_API_KEY) return { enabled: true, provider, model: env.ANTHROPIC_MODEL };
  if (provider === 'openai' && env.OPENAI_API_KEY) return { enabled: true, provider, model: env.OPENAI_MODEL };
  return {
    enabled: false,
    provider: provider || null,
    setup: provider
      ? `AI_PROVIDER=${provider} tanlangan, lekin ${provider === 'anthropic' ? 'ANTHROPIC_API_KEY' : 'OPENAI_API_KEY'} kiritilmagan.`
      : 'AI mentor sozlanmagan: server/.env faylida AI_PROVIDER=anthropic (yoki openai) va tegishli API kalitni kiriting, so\'ng serverni qayta ishga tushiring.',
  };
}

async function postJson(url, headers, body, fetchImpl) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: ctrl.signal });
    const text = await res.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch {
      /* matn */
    }
    if (!res.ok) {
      const msg = data?.error?.message || text.slice(0, 200) || res.statusText;
      const status = res.status === 429 ? 429 : 502;
      throw new AppError(status, res.status === 429 ? 'AI_RATE_LIMIT' : 'AI_PROVIDER_ERROR', `AI xizmati xatosi (${res.status}): ${msg}`);
    }
    return data;
  } catch (e) {
    if (e instanceof AppError) throw e;
    if (e?.name === 'AbortError') throw new AppError(504, 'AI_TIMEOUT', 'AI xizmati javob bermadi (timeout)');
    throw new AppError(502, 'AI_NETWORK', `AI xizmatiga ulanib bo'lmadi: ${e?.message ?? e}`);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * @param {{ system: string, messages: Array<{role:'user'|'assistant', content:string}>, maxTokens?: number }} input
 * @returns {Promise<string>}
 */
export async function complete({ system, messages, maxTokens = 1200 }, { fetchImpl = globalThis.fetch, config = env } = {}) {
  if (config.AI_PROVIDER === 'anthropic' && config.ANTHROPIC_API_KEY) {
    const data = await postJson(
      'https://api.anthropic.com/v1/messages',
      { 'x-api-key': config.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
      { model: config.ANTHROPIC_MODEL, max_tokens: maxTokens, system, messages },
      fetchImpl
    );
    return (data?.content ?? [])
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join('\n')
      .trim();
  }
  if (config.AI_PROVIDER === 'openai' && config.OPENAI_API_KEY) {
    const data = await postJson(
      'https://api.openai.com/v1/chat/completions',
      { authorization: `Bearer ${config.OPENAI_API_KEY}` },
      { model: config.OPENAI_MODEL, max_completion_tokens: maxTokens, messages: [{ role: 'system', content: system }, ...messages] },
      fetchImpl
    );
    return String(data?.choices?.[0]?.message?.content ?? '').trim();
  }
  throw new AppError(503, 'AI_NOT_CONFIGURED', aiStatus().setup);
}
