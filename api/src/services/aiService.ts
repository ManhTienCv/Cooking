import { createHash } from 'node:crypto';
import { env } from '../env.js';

export type AiProviderName = 'groq' | 'gemini' | 'openrouter';

interface CacheEntry {
  expiresAt: number;
  payload: Record<string, unknown> | unknown[];
  provider: AiProviderName;
}

/** Bounded in-memory LRU/TTL cache — avoids blocking writeFileSync on ephemeral Render disk */
const MAX_CACHE_ENTRIES = 200;
const CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour
const memoryCache = new Map<string, CacheEntry>();

function cacheKeyForPrompt(prompt: string): string {
  return createHash('sha256').update(prompt).digest('hex');
}

function getCachedEntry(key: string): CacheEntry | null {
  const entry = memoryCache.get(key);
  if (!entry) return null;
  if (Date.now() >= entry.expiresAt) {
    memoryCache.delete(key);
    return null;
  }
  // Refresh LRU recency
  memoryCache.delete(key);
  memoryCache.set(key, entry);
  return entry;
}

function setCachedEntry(
  key: string,
  payload: Record<string, unknown> | unknown[],
  provider: AiProviderName
): void {
  if (memoryCache.has(key)) {
    memoryCache.delete(key);
  } else if (memoryCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = memoryCache.keys().next().value;
    if (oldestKey !== undefined) {
      memoryCache.delete(oldestKey);
    }
  }
  memoryCache.set(key, {
    expiresAt: Date.now() + CACHE_TTL_MS,
    payload,
    provider,
  });
}

/* ──────────────────────────────────────────────────────────────
 *  Multi-provider AI — thử lần lượt các provider khả dụng.
 *  Khi 1 provider hết quota (429) hoặc lỗi, tự chuyển sang cái tiếp theo.
 *  Thứ tự ưu tiên: Gemini (mặc định gemini-3-flash-preview) → Groq → OpenRouter → null
 * ────────────────────────────────────────────────────────────── */

type AiProvider = {
  id: AiProviderName;
  label: string;
  call: (prompt: string, timeoutMs: number) => Promise<string | null>;
};

function getProviders(): AiProvider[] {
  const list: AiProvider[] = [];

  // 1. Google Gemini (ưu tiên số 1 — hỗ trợ GEMINI_API_KEY hoặc AI_API_KEY)
  if (env.aiApiKey) list.push({ id: 'gemini', label: 'Gemini', call: callGemini });

  // 2. Groq — Llama models (dự phòng nhanh khi Gemini hết quota / lỗi)
  const groqKey = (process.env.GROQ_API_KEY ?? '').trim();
  if (groqKey) list.push({ id: 'groq', label: 'Groq', call: callGroq });

  // 3. OpenRouter — free models (dự phòng cuối)
  const orKey = (process.env.OPENROUTER_API_KEY ?? '').trim();
  if (orKey) list.push({ id: 'openrouter', label: 'OpenRouter', call: callOpenRouter });

  return list;
}

/* ──────── Public API ──────── */

export async function generateContentWithMeta(
  prompt: string,
  forceRefresh = false,
  timeoutMs = 30_000
): Promise<{ data: Record<string, unknown> | unknown[]; provider: AiProviderName } | null> {
  const key = cacheKeyForPrompt(prompt);
  if (!forceRefresh) {
    const cached = getCachedEntry(key);
    if (cached) {
      return { data: cached.payload, provider: cached.provider };
    }
  }

  const providers = getProviders();
  const overallDeadline = Date.now() + timeoutMs;

  for (let i = 0; i < providers.length; i++) {
    const provider = providers[i]!;
    const remaining = overallDeadline - Date.now();
    if (remaining < 2_500) break;
    const isLast = i === providers.length - 1;
    // Dành tối đa 75% ngân sách cho provider ưu tiên (Gemini) nếu vẫn còn provider dự phòng phía sau
    const providerBudget = isLast
      ? remaining
      : Math.min(remaining, Math.max(6_000, Math.min(remaining - 4_000, Math.round(timeoutMs * 0.75))));

    try {
      const text = await provider.call(prompt, providerBudget);
      if (text) {
        const parsed = parseAiJson(text);
        if (parsed) {
          setCachedEntry(key, parsed, provider.id);
          return { data: parsed, provider: provider.id };
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[AI] ${provider.label} failed:`, msg);
    }
  }

  if (providers.length === 0) {
    console.error('[AI] No API keys configured. Set GEMINI_API_KEY (or AI_API_KEY), GROQ_API_KEY, or OPENROUTER_API_KEY.');
  }
  return null;
}

export async function generateContent(
  prompt: string,
  forceRefresh = false,
  timeoutMs = 30_000
): Promise<Record<string, unknown> | unknown[] | null> {
  const result = await generateContentWithMeta(prompt, forceRefresh, timeoutMs);
  return result?.data ?? null;
}

/* ──────── Provider: Google Gemini ──────── */

const GEMINI_FALLBACK_MODELS = [
  'gemini-3-flash-preview',
  'gemini-3.1-flash-lite',
  'gemini-3.5-flash-lite',
  'gemini-2.5-flash',
] as const;

async function callGeminiModel(model: string, prompt: string, timeoutMs: number): Promise<{ status: number; text: string | null }> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.aiApiKey },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.3,
        maxOutputTokens: 8192,
        responseMimeType: 'application/json',
      },
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!res.ok) {
    const errBody = await res.text().catch(() => '');
    console.error(`[AI:Gemini:${model}]`, res.status, errBody.slice(0, 200));
    return { status: res.status, text: null };
  }

  const json = (await res.json()) as {
    candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[];
  };
  const parts = json.candidates?.[0]?.content?.parts ?? [];
  const text = parts
    .filter((p) => !p.thought)
    .map((p) => p.text ?? '')
    .join('')
    .trim();
  return { status: res.status, text: text || null };
}

async function callGemini(prompt: string, timeoutMs: number): Promise<string | null> {
  const candidates = Array.from(
    new Set([env.geminiModel, ...GEMINI_FALLBACK_MODELS].filter(Boolean))
  );
  const deadline = Date.now() + timeoutMs;
  const perModelCap = Math.max(8_000, Math.min(24_000, Math.round(timeoutMs * 0.7)));

  for (let i = 0; i < candidates.length; i++) {
    const model = candidates[i]!;
    const remaining = deadline - Date.now();
    if (remaining < 2_500) break;
    const isLast = i === candidates.length - 1;
    const attemptTimeout = isLast ? remaining : Math.min(perModelCap, remaining);

    try {
      const res = await callGeminiModel(model, prompt, attemptTimeout);
      if (res.text) return res.text;

      // Nếu bị 401/403 (sai hoặc khóa API key) thì dừng sớm, chuyển thẳng sang provider khác
      if (res.status === 401 || res.status === 403) {
        return null;
      }
      // 404/400 (model cũ/không hỗ trợ), 429 (hết quota model này), 500/503 -> thử model Gemini dự phòng tiếp theo
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[AI:Gemini:${model}] failed:`, msg);
    }
  }
  return null;
}

/* ──────── Provider: Groq (Backup) ──────── */

const GROQ_FALLBACK_MODELS = ['openai/gpt-oss-120b', 'openai/gpt-oss-20b'] as const;

async function callGroq(prompt: string, timeoutMs: number): Promise<string | null> {
  const apiKey = (process.env.GROQ_API_KEY ?? '').trim();
  const url = 'https://api.groq.com/openai/v1/chat/completions';
  const configured = (process.env.GROQ_MODEL ?? '').trim();
  const candidates = Array.from(
    new Set([configured, ...GROQ_FALLBACK_MODELS].filter(Boolean))
  );
  const deadline = Date.now() + timeoutMs;

  for (const model of candidates) {
    const remaining = deadline - Date.now();
    if (remaining < 2_500) break;
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          messages: [{ role: 'user', content: prompt }],
          temperature: 0.2,
          max_tokens: 4096,
        }),
        signal: AbortSignal.timeout(Math.min(18_000, remaining)),
      });

      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        console.error(`[AI:Groq:${model}]`, res.status, errBody.slice(0, 200));
        if (res.status === 401 || res.status === 403) return null;
        continue;
      }

      const json = (await res.json()) as {
        choices?: { message?: { content?: string } }[];
      };
      const content = json.choices?.[0]?.message?.content ?? null;
      if (content) return content;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[AI:Groq:${model}] failed:`, msg);
    }
  }
  return null;
}

/* ──────── Provider: OpenRouter (Free models) ──────── */

async function callOpenRouter(prompt: string, timeoutMs: number): Promise<string | null> {
  const apiKey = (process.env.OPENROUTER_API_KEY ?? '').trim();
  const url = 'https://openrouter.ai/api/v1/chat/completions';
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: (process.env.OPENROUTER_MODEL ?? 'google/gemma-4-31b-it:free').trim(),
      messages: [{ role: 'user', content: prompt }],
      temperature: 0.2,
      max_tokens: 4096,
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!res.ok) {
    const errBody = await res.text().catch(() => '');
    console.error('[AI:OpenRouter]', res.status, errBody.slice(0, 200));
    return null;
  }

  const json = (await res.json()) as {
    choices?: { message?: { content?: string } }[];
  };
  return json.choices?.[0]?.message?.content ?? null;
}

/* ──────── JSON Parser ──────── */

function parseAiJson(raw: string): Record<string, unknown> | unknown[] | null {
  let cleaned = raw.trim();

  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fenceMatch) cleaned = fenceMatch[1]!.trim();

  try {
    return JSON.parse(cleaned) as Record<string, unknown> | unknown[];
  } catch { /* continue */ }

  const objMatch = cleaned.match(/(\{[\s\S]*\})/);
  if (objMatch) {
    try {
      return JSON.parse(objMatch[1]!) as Record<string, unknown>;
    } catch { /* continue */ }
  }
  const arrMatch = cleaned.match(/(\[[\s\S]*\])/);
  if (arrMatch) {
    try {
      return JSON.parse(arrMatch[1]!) as unknown[];
    } catch { /* continue */ }
  }

  console.error('[AI] Could not parse JSON from AI response:', cleaned.slice(0, 200));
  return null;
}
