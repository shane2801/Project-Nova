const OLLAMA_URL = process.env.OLLAMA_URL ?? "http://localhost:11434";
export const OLLAMA_MODEL = process.env.OLLAMA_MODEL ?? "llama3.2:3b";

function withTimeout(ms: number): AbortSignal {
  const ctrl = new AbortController();
  setTimeout(() => ctrl.abort(), ms);
  return ctrl.signal;
}

export type OllamaStatus = {
  up: boolean;
  hasModel: boolean;
  models: string[];
  error?: string;
};

/** Quick health check — is Ollama running and is our model pulled? */
export async function ollamaStatus(): Promise<OllamaStatus> {
  try {
    const res = await fetch(`${OLLAMA_URL}/api/tags`, {
      cache: "no-store",
      signal: withTimeout(3000),
    });
    if (!res.ok) return { up: false, hasModel: false, models: [], error: `HTTP ${res.status}` };
    const data = await res.json();
    const models: string[] = (data.models ?? []).map((m: { name: string }) => m.name);
    // Match with or without an explicit :tag (e.g. "llama3.2:3b" vs "llama3.2").
    const base = OLLAMA_MODEL.split(":")[0];
    const hasModel = models.some((m) => m === OLLAMA_MODEL || m.split(":")[0] === base);
    return { up: true, hasModel, models };
  } catch (err) {
    return { up: false, hasModel: false, models: [], error: err instanceof Error ? err.message : String(err) };
  }
}

/** Non-streaming completion. Throws if Ollama is unreachable or errors. */
export async function ollamaGenerate(
  prompt: string,
  opts?: { system?: string; temperature?: number; timeoutMs?: number },
): Promise<string> {
  const res = await fetch(`${OLLAMA_URL}/api/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: OLLAMA_MODEL,
      prompt,
      system: opts?.system,
      stream: false,
      options: { temperature: opts?.temperature ?? 0.4 },
    }),
    signal: withTimeout(opts?.timeoutMs ?? 90_000),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Ollama ${res.status}: ${body.slice(0, 200)}`);
  }
  const data = await res.json();
  return (data.response ?? "").trim();
}
