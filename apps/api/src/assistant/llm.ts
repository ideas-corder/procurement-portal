// llm.ts — the local model, through Ollama's HTTP API.
//
// The model runs on the same machine (or a container next to the API), so no
// API key and no data leaves the company. It is used for ONE job: reading the
// user's question and returning a small JSON object (which question, which
// tender, which supplier). It never produces a number the user sees: every
// figure in an answer is computed and written by AssistantService.
//
// Config:
//   OLLAMA_URL         default http://127.0.0.1:11434
//   OLLAMA_MODEL       default hf.co/Qwen/Qwen2.5-3B-Instruct-GGUF:Q4_K_M
//   OLLAMA_TIMEOUT_MS  default 20000

export const OLLAMA_URL = (process.env.OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/+$/, '');
export const OLLAMA_MODEL = process.env.OLLAMA_MODEL || 'hf.co/Qwen/Qwen2.5-3B-Instruct-GGUF:Q4_K_M';
const TIMEOUT_MS = Number(process.env.OLLAMA_TIMEOUT_MS) > 0 ? Number(process.env.OLLAMA_TIMEOUT_MS) : 20000;

/**
 * Ask the model for a JSON object shaped by `schema` (Ollama structured
 * output). Temperature 0: the same question should read the same way twice.
 * Throws on timeout, transport error or unparseable output; the caller falls
 * back to keyword rules.
 */
export async function chatJson<T>(system: string, user: string, schema: object): Promise<T> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${OLLAMA_URL}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      signal: ac.signal,
      body: JSON.stringify({
        model: OLLAMA_MODEL,
        stream: false,
        format: schema,
        options: { temperature: 0 },
        // Keep the model in (GPU) memory between questions; reloading it after
        // Ollama's default 5-minute idle makes the next question slow.
        keep_alive: process.env.OLLAMA_KEEP_ALIVE || '30m',
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
      }),
    });
    if (!res.ok) throw new Error(`ollama ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const body: any = await res.json();
    const text = String(body?.message?.content ?? '');
    return JSON.parse(text) as T;
  } finally {
    clearTimeout(timer);
  }
}

/** Is the model server up and the model present? For the widget's status dot. */
export async function modelStatus(): Promise<{ up: boolean; model: string; present: boolean }> {
  try {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 3000);
    const r = await fetch(`${OLLAMA_URL}/api/tags`, { signal: ac.signal });
    clearTimeout(t);
    if (!r.ok) return { up: false, model: OLLAMA_MODEL, present: false };
    const j: any = await r.json();
    const names: string[] = (j?.models ?? []).map((m: any) => String(m?.name ?? m?.model ?? ''));
    const present = names.some(n => n === OLLAMA_MODEL || n.startsWith(OLLAMA_MODEL));
    return { up: true, model: OLLAMA_MODEL, present };
  } catch {
    return { up: false, model: OLLAMA_MODEL, present: false };
  }
}
