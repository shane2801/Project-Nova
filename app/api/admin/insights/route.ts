import { requireAdmin } from "@/lib/admin-guard";
import { computeInsightStats, generateInsightText } from "@/lib/insights";
import { ollamaStatus, OLLAMA_MODEL } from "@/lib/ollama";

// In-memory cache of the last generated insight (survives until server restart).
const globalForInsights = globalThis as unknown as {
  __lastInsight?: { text: string; model: string; at: string };
};

export async function GET() {
  await requireAdmin();
  const [stats, ollama] = await Promise.all([computeInsightStats(), ollamaStatus()]);
  const cached = globalForInsights.__lastInsight ?? null;
  return Response.json({ stats, insight: cached, ollama, model: OLLAMA_MODEL });
}

export async function POST() {
  await requireAdmin();
  const ollama = await ollamaStatus();
  if (!ollama.up) {
    return Response.json(
      { error: `Ollama isn't reachable. Start it, then try again.`, ollama },
      { status: 503 },
    );
  }
  if (!ollama.hasModel) {
    return Response.json(
      { error: `Model "${OLLAMA_MODEL}" isn't pulled. Run: ollama pull ${OLLAMA_MODEL}`, ollama },
      { status: 503 },
    );
  }

  const stats = await computeInsightStats();
  try {
    const { text, model } = await generateInsightText(stats);
    const at = new Date().toISOString();
    globalForInsights.__lastInsight = { text, model, at };
    return Response.json({ stats, insight: { text, model, at }, ollama, model: OLLAMA_MODEL });
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : "Insight generation failed", stats, ollama },
      { status: 502 },
    );
  }
}
