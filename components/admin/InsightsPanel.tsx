"use client";

import { useCallback, useEffect, useState } from "react";
import { Sparkles, Loader2, AlertCircle, Zap, Clock, Server, TrendingUp, TrendingDown, Users, CheckCircle2, Leaf, BarChart3 } from "lucide-react";

type Stats = {
  rangeDays: number;
  totalSessions: number;
  totalEnergyKwh: number;
  avgDurationMin: number;
  avgEnergyPerSessionKwh: number;
  sessionsPerDay: number;
  activeUsers: number;
  co2AvoidedKg: number;
  transfersAccepted: number;
  busiestDay: string;
  stations: { identity: string; sessions: number; energyKwh: number; utilizationPct: number; downtimePct: number; maintenanceHours: number }[];
  peakHours: { hour: number; sessions: number }[];
  byDayOfWeek: { day: string; sessions: number }[];
  weeklySessions: { weekStart: string; sessions: number }[];
  rates: { completionPct: number; noShowPct: number; contentionPct: number };
  trend: { sessionsChangePct: number | null; energyChangePct: number | null };
  gradeDistribution: { good: number; fair: number; low: number };
  demand: { bookings: number; completed: number; rejectedContention: number; noShows: number; cancelled: number };
  topDepartments: { name: string; sessions: number }[];
  topVehicles: { name: string; sessions: number }[];
};
type Insight = { text: string; model: string; at: string };
type Ollama = { up: boolean; hasModel: boolean; models: string[]; error?: string };
type Payload = { stats: Stats; insight: Insight | null; ollama: Ollama; model: string };

export function InsightsPanel() {
  const [data, setData] = useState<Payload | null>(null);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/admin/insights", { cache: "no-store" });
      setData(await res.json());
    } catch {
      setError("Could not load insights data.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function generate() {
    setGenerating(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/insights", { method: "POST" });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error ?? "Generation failed");
        if (json.ollama) setData((d) => (d ? { ...d, ollama: json.ollama } : d));
      } else {
        setData(json);
      }
    } catch {
      setError("Generation failed — is Ollama running?");
    } finally {
      setGenerating(false);
    }
  }

  if (loading || !data) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-12 text-center">
        <Loader2 className="w-6 h-6 animate-spin text-slate-300 mx-auto" />
      </div>
    );
  }

  const { stats, insight, ollama, model } = data;
  const ready = ollama.up && ollama.hasModel;
  const maxDow = Math.max(1, ...stats.byDayOfWeek.map((d) => d.sessions));

  return (
    <div className="space-y-5">
      {/* Header + generate */}
      <div className="bg-white border border-slate-200 rounded-xl p-5">
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div>
            <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-widest flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5" /> AI insights
            </div>
            <div className="text-sm text-slate-600 mt-1">
              Local analysis of the last {stats.rangeDays} days · model <span className="font-mono">{model}</span>
            </div>
          </div>
          <button
            onClick={generate}
            disabled={generating || !ready}
            className="inline-flex items-center gap-2 bg-slate-900 hover:bg-slate-800 text-white text-sm font-semibold px-4 py-2 rounded-lg disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {generating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
            {insight ? "Regenerate" : "Generate insights"}
          </button>
        </div>

        {!ready && (
          <div className="mt-3 text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 flex items-start gap-2">
            <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
            <div>
              {!ollama.up ? (
                <>Ollama isn&apos;t running. Install it, then start it — the stats below still work without it.</>
              ) : (
                <>Model <span className="font-mono">{model}</span> isn&apos;t pulled. Run <code className="bg-amber-100 px-1 rounded">ollama pull {model}</code>.</>
              )}
            </div>
          </div>
        )}
        {error && (
          <div className="mt-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2 flex items-start gap-2">
            <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
            {error}
          </div>
        )}

        {insight && (
          <div className="mt-4 border-t border-slate-100 pt-4">
            {renderInsight(insight.text)}
            <div className="text-[10px] text-slate-400 mt-3">
              Generated {new Date(insight.at).toLocaleString()} · {insight.model}
            </div>
          </div>
        )}
      </div>

      {/* Stat tiles */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Tile icon={<Zap className="w-4 h-4" />} label="Sessions" value={String(stats.totalSessions)} trend={stats.trend.sessionsChangePct} hint={`${stats.sessionsPerDay}/day`} />
        <Tile icon={<TrendingUp className="w-4 h-4" />} label="Energy" value={`${stats.totalEnergyKwh} kWh`} trend={stats.trend.energyChangePct} hint={`${stats.avgEnergyPerSessionKwh} kWh/session`} />
        <Tile icon={<Users className="w-4 h-4" />} label="Active users" value={String(stats.activeUsers)} hint={`busiest: ${stats.busiestDay}`} />
        <Tile icon={<Clock className="w-4 h-4" />} label="Avg session" value={`${stats.avgDurationMin} min`} />
        <Tile icon={<CheckCircle2 className="w-4 h-4" />} label="Completion" value={`${stats.rates.completionPct}%`} hint={`${stats.demand.completed} of ${stats.demand.bookings}`} />
        <Tile icon={<AlertCircle className="w-4 h-4" />} label="No-show rate" value={`${stats.rates.noShowPct}%`} hint={`${stats.demand.noShows} no-shows`} />
        <Tile icon={<AlertCircle className="w-4 h-4" />} label="Unmet demand" value={`${stats.rates.contentionPct}%`} hint={`${stats.demand.rejectedContention} lost contention`} />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Stations */}
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-widest mb-3 flex items-center gap-1.5">
            <Server className="w-3.5 h-3.5" /> Station utilization
          </div>
          <div className="space-y-2.5">
            {stats.stations.length === 0 && <div className="text-sm text-slate-400">No sessions in range.</div>}
            {stats.stations.map((s) => (
              <div key={s.identity}>
                <div className="flex items-center justify-between text-xs mb-1">
                  <span className="font-mono text-slate-700">{s.identity}</span>
                  <span className="text-slate-500">
                    {s.sessions} sessions · {s.energyKwh} kWh · {s.utilizationPct}%
                  </span>
                </div>
                <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
                  <div className="h-full bg-emerald-500" style={{ width: `${Math.min(100, s.utilizationPct)}%` }} />
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Peak hours + day of week */}
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-widest mb-3 flex items-center gap-1.5">
            <Clock className="w-3.5 h-3.5" /> When it&apos;s busy
          </div>
          <div className="text-xs text-slate-500 mb-1">Busiest hours</div>
          <div className="flex flex-wrap gap-1.5 mb-4">
            {stats.peakHours.length === 0 && <span className="text-sm text-slate-400">n/a</span>}
            {stats.peakHours.map((h) => (
              <span key={h.hour} className="text-xs font-mono bg-slate-100 text-slate-700 px-2 py-1 rounded">
                {String(h.hour).padStart(2, "0")}:00 · {h.sessions}
              </span>
            ))}
          </div>
          <div className="text-xs text-slate-500 mb-1">By day of week</div>
          <div className="flex items-end gap-1.5 h-20">
            {stats.byDayOfWeek.map((d) => (
              <div key={d.day} className="flex-1 flex flex-col items-center justify-end gap-1">
                <div
                  className="w-full bg-slate-300 rounded-t min-h-[2px]"
                  style={{ height: `${Math.round((d.sessions / maxDow) * 56)}px` }}
                  title={`${d.sessions} sessions`}
                />
                <span className="text-[10px] text-slate-500">{d.day}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Weekly trend + user reliability */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-widest mb-3 flex items-center gap-1.5">
            <BarChart3 className="w-3.5 h-3.5" /> Weekly sessions
          </div>
          {stats.weeklySessions.length === 0 ? (
            <div className="text-sm text-slate-400">No data in range.</div>
          ) : (
            <div className="flex items-end gap-1 h-24">
              {(() => {
                const max = Math.max(1, ...stats.weeklySessions.map((x) => x.sessions));
                return stats.weeklySessions.map((w) => (
                  <div key={w.weekStart} className="flex-1 flex flex-col items-center justify-end" title={`Week of ${w.weekStart}: ${w.sessions} sessions`}>
                    <div className="w-full bg-emerald-400 rounded-t min-h-[2px]" style={{ height: `${Math.round((w.sessions / max) * 88)}px` }} />
                  </div>
                ));
              })()}
            </div>
          )}
          <div className="text-[10px] text-slate-400 mt-2">
            Oldest → newest ({stats.weeklySessions.length} weeks)
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-widest mb-3 flex items-center gap-1.5">
            <Users className="w-3.5 h-3.5" /> User reliability grades
          </div>
          {(() => {
            const g = stats.gradeDistribution;
            const total = Math.max(1, g.good + g.fair + g.low);
            return (
              <>
                <div className="flex h-3 rounded-full overflow-hidden mb-3">
                  <div className="bg-emerald-500" style={{ width: `${(g.good / total) * 100}%` }} />
                  <div className="bg-amber-500" style={{ width: `${(g.fair / total) * 100}%` }} />
                  <div className="bg-rose-500" style={{ width: `${(g.low / total) * 100}%` }} />
                </div>
                <div className="flex flex-wrap gap-4 text-xs">
                  <span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-emerald-500" /> Good · {g.good}</span>
                  <span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-amber-500" /> Fair · {g.fair}</span>
                  <span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-rose-500" /> Low · {g.low}</span>
                </div>
                <div className="text-xs text-slate-500 mt-3">
                  {stats.transfersAccepted} booking transfer{stats.transfersAccepted === 1 ? "" : "s"} accepted in range.
                </div>
              </>
            );
          })()}
        </div>
      </div>
    </div>
  );
}

function Tile({
  icon,
  label,
  value,
  hint,
  trend,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  hint?: string;
  trend?: number | null;
}) {
  return (
    <div className="bg-white border border-slate-200 rounded-xl p-4">
      <div className="text-[10px] font-semibold text-slate-500 uppercase tracking-widest flex items-center gap-1.5">
        {icon} {label}
      </div>
      <div className="flex items-baseline gap-2 mt-1">
        <div className="text-2xl font-bold text-slate-900 tabular-nums">{value}</div>
        {trend != null && (
          <span
            className={`inline-flex items-center gap-0.5 text-[11px] font-semibold ${
              trend > 0 ? "text-emerald-600" : trend < 0 ? "text-rose-600" : "text-slate-400"
            }`}
          >
            {trend > 0 ? <TrendingUp className="w-3 h-3" /> : trend < 0 ? <TrendingDown className="w-3 h-3" /> : null}
            {trend > 0 ? "+" : ""}
            {trend}%
          </span>
        )}
      </div>
      {hint && <div className="text-[10px] text-slate-400 mt-0.5">{hint}</div>}
    </div>
  );
}

// Parse the model's markdown into scannable section cards + a "Bottom line" callout.
type Section = { heading: string; bullets: string[]; paras: string[] };

function stripInline(s: string): string {
  return s.replace(/\*\*(.*?)\*\*/g, "$1").replace(/`([^`]*)`/g, "$1").replace(/^\*+|\*+$/g, "").trim();
}

function parseInsight(text: string): { sections: Section[]; bottomLine: string | null } {
  const sections: Section[] = [];
  let cur: Section | null = null;
  let bottomLine: string | null = null;

  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) continue;

    const bl = line.match(/^\**\s*bottom line\s*[:*]*\s*(.*)$/i);
    if (bl) {
      bottomLine = stripInline(bl[1]);
      continue;
    }
    const h = line.match(/^#{1,4}\s+(.*)$/);
    if (h) {
      cur = { heading: stripInline(h[1]), bullets: [], paras: [] };
      sections.push(cur);
      continue;
    }
    if (!cur) {
      cur = { heading: "", bullets: [], paras: [] };
      sections.push(cur);
    }
    const b = line.match(/^[-*•]\s+(.*)$/);
    if (b) cur.bullets.push(stripInline(b[1]));
    else cur.paras.push(stripInline(line));
  }
  return { sections, bottomLine };
}

function renderInsight(text: string) {
  const { sections, bottomLine } = parseInsight(text);
  const cards = sections.filter((s) => s.heading || s.bullets.length || s.paras.length);
  return (
    <div>
      <div className="grid sm:grid-cols-2 gap-3">
        {cards.map((s, i) => (
          <div key={i} className="rounded-lg border border-slate-100 bg-slate-50/60 p-3">
            {s.heading && (
              <div className="text-xs font-semibold text-slate-900 mb-1.5 uppercase tracking-wide">{s.heading}</div>
            )}
            {s.bullets.length > 0 && (
              <ul className="list-disc pl-4 space-y-1 text-[13px] text-slate-700 leading-snug">
                {s.bullets.map((b, j) => (
                  <li key={j}>{b}</li>
                ))}
              </ul>
            )}
            {s.paras.map((p, j) => (
              <p key={j} className="text-[13px] text-slate-700 leading-snug mt-1">
                {p}
              </p>
            ))}
          </div>
        ))}
      </div>
      {bottomLine && (
        <div className="mt-3 rounded-lg bg-emerald-50 border border-emerald-200 px-3 py-2 text-sm text-emerald-900">
          <span className="font-semibold">Bottom line: </span>
          {bottomLine}
        </div>
      )}
    </div>
  );
}
