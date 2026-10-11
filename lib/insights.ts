import { db } from "@/lib/db";
import { ollamaGenerate, OLLAMA_MODEL } from "@/lib/ollama";
import { gradeOf } from "@/lib/grading";

const RANGE_DAYS = 90;
const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
// Sustainability estimate: EV ~0.18 kWh/km, petrol car ~0.19 kg CO2/km.
const KWH_PER_KM = 0.18;
const CO2_KG_PER_KM = 0.19;

export type InsightStats = {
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
  stations: {
    identity: string;
    sessions: number;
    energyKwh: number;
    utilizationPct: number;
    downtimePct: number;
    maintenanceHours: number;
  }[];
  peakHours: { hour: number; sessions: number }[];
  byDayOfWeek: { day: string; sessions: number }[];
  weeklySessions: { weekStart: string; sessions: number }[];
  rates: { completionPct: number; noShowPct: number; contentionPct: number };
  trend: { sessionsChangePct: number | null; energyChangePct: number | null };
  gradeDistribution: { good: number; fair: number; low: number };
  demand: {
    bookings: number;
    completed: number;
    rejectedContention: number; // lost a contention window → unmet demand
    noShows: number;
    cancelled: number;
  };
  topDepartments: { name: string; sessions: number }[];
  topVehicles: { name: string; sessions: number }[];
};

/** Aggregates the last RANGE_DAYS of activity into compact, PII-free stats. */
export async function computeInsightStats(): Promise<InsightStats> {
  const now = new Date();
  const since = new Date(now.getTime() - RANGE_DAYS * 24 * 60 * 60 * 1000);

  const sessions = await db.chargingSession.findMany({
    where: { startTime: { gte: since } },
    select: {
      userId: true,
      stationIdentity: true,
      startTime: true,
      durationSec: true,
      energyWh: true,
      departmentSnap: true,
      carMakeSnap: true,
    },
  });

  const totalSessions = sessions.length;
  const totalEnergyWh = sessions.reduce((a, s) => a + (s.energyWh ?? 0), 0);
  const totalDurationSec = sessions.reduce((a, s) => a + (s.durationSec ?? 0), 0);

  // Per-station aggregation
  const rangeHours = RANGE_DAYS * 24;
  const stationMap = new Map<string, { sessions: number; energyWh: number; durationSec: number }>();
  const hourHist = new Array(24).fill(0);
  const dowHist = new Array(7).fill(0);
  const deptMap = new Map<string, number>();
  const vehicleMap = new Map<string, number>();

  for (const s of sessions) {
    const st = stationMap.get(s.stationIdentity) ?? { sessions: 0, energyWh: 0, durationSec: 0 };
    st.sessions++;
    st.energyWh += s.energyWh ?? 0;
    st.durationSec += s.durationSec ?? 0;
    stationMap.set(s.stationIdentity, st);

    const d = new Date(s.startTime);
    hourHist[d.getHours()]++;
    dowHist[d.getDay()]++;
    if (s.departmentSnap) deptMap.set(s.departmentSnap, (deptMap.get(s.departmentSnap) ?? 0) + 1);
    if (s.carMakeSnap) vehicleMap.set(s.carMakeSnap, (vehicleMap.get(s.carMakeSnap) ?? 0) + 1);
  }

  // Maintenance downtime per station (in range)
  const blocks = await db.maintenanceBlock.findMany({
    where: { startAt: { lt: now }, endAt: { gt: since } },
    select: { stationIdentity: true, startAt: true, endAt: true },
  });
  const maintMap = new Map<string, number>();
  for (const b of blocks) {
    const hrs = (b.endAt.getTime() - b.startAt.getTime()) / 3_600_000;
    maintMap.set(b.stationIdentity, (maintMap.get(b.stationIdentity) ?? 0) + hrs);
  }

  const stations = [...stationMap.entries()]
    .map(([identity, v]) => ({
      identity,
      sessions: v.sessions,
      energyKwh: Math.round(v.energyWh / 1000),
      utilizationPct: Math.round((v.durationSec / 3600 / rangeHours) * 1000) / 10,
      downtimePct: Math.round(((maintMap.get(identity) ?? 0) / rangeHours) * 1000) / 10,
      maintenanceHours: Math.round(maintMap.get(identity) ?? 0),
    }))
    .sort((a, b) => b.sessions - a.sessions);

  const peakHours = hourHist
    .map((sessions, hour) => ({ hour, sessions }))
    .filter((h) => h.sessions > 0)
    .sort((a, b) => b.sessions - a.sessions)
    .slice(0, 5);

  const byDayOfWeek = dowHist.map((sessions, i) => ({ day: DOW[i], sessions }));

  // Booking demand signals (last RANGE_DAYS)
  const bookings = await db.booking.findMany({
    where: { startAt: { gte: since } },
    select: { status: true },
  });
  const count = (s: string) => bookings.filter((b) => b.status === s).length;
  const demand = {
    bookings: bookings.length,
    completed: count("completed"),
    rejectedContention: count("rejected"),
    noShows: count("no_show"),
    cancelled: count("cancelled"),
  };

  const topN = (m: Map<string, number>) =>
    [...m.entries()].map(([name, sessions]) => ({ name, sessions })).sort((a, b) => b.sessions - a.sessions).slice(0, 5);

  // Distinct active users
  const activeUsers = new Set(sessions.map((s) => s.userId)).size;

  // Weekly session buckets (7-day buckets from `since`)
  const weekMs = 7 * 24 * 60 * 60 * 1000;
  const numWeeks = Math.ceil((now.getTime() - since.getTime()) / weekMs);
  const weekly = new Array(numWeeks).fill(0);
  for (const s of sessions) {
    const idx = Math.min(numWeeks - 1, Math.floor((new Date(s.startTime).getTime() - since.getTime()) / weekMs));
    if (idx >= 0) weekly[idx]++;
  }
  const weeklySessions = weekly.map((sessions, i) => ({
    weekStart: new Date(since.getTime() + i * weekMs).toISOString().slice(0, 10),
    sessions,
  }));

  // Trend: recent half vs prior half of the range
  const mid = new Date(since.getTime() + (now.getTime() - since.getTime()) / 2);
  let recentSessions = 0, priorSessions = 0, recentEnergy = 0, priorEnergy = 0;
  for (const s of sessions) {
    const recent = new Date(s.startTime) >= mid;
    if (recent) { recentSessions++; recentEnergy += s.energyWh ?? 0; }
    else { priorSessions++; priorEnergy += s.energyWh ?? 0; }
  }
  const pctChange = (recent: number, prior: number): number | null =>
    prior === 0 ? null : Math.round(((recent - prior) / prior) * 1000) / 10;

  // Sustainability estimate
  const totalEnergyKwh = Math.round(totalEnergyWh / 1000);
  const co2AvoidedKg = Math.round((totalEnergyWh / 1000 / KWH_PER_KM) * CO2_KG_PER_KM);

  // Transfers accepted in range
  const transfersAccepted = await db.transferRequest.count({
    where: { status: "accepted", resolvedAt: { gte: since } },
  });

  // User reliability grade distribution
  const users = await db.user.findMany({ select: { score: true } });
  const gradeDistribution = { good: 0, fair: 0, low: 0 };
  for (const u of users) gradeDistribution[gradeOf(u.score)]++;

  const busiestDay = byDayOfWeek.reduce((a, b) => (b.sessions > a.sessions ? b : a), byDayOfWeek[0]).day;

  return {
    rangeDays: RANGE_DAYS,
    totalSessions,
    totalEnergyKwh,
    avgDurationMin: totalSessions ? Math.round(totalDurationSec / totalSessions / 60) : 0,
    avgEnergyPerSessionKwh: totalSessions ? Math.round((totalEnergyWh / totalSessions / 1000) * 10) / 10 : 0,
    sessionsPerDay: Math.round((totalSessions / RANGE_DAYS) * 10) / 10,
    activeUsers,
    co2AvoidedKg,
    transfersAccepted,
    busiestDay,
    stations,
    peakHours,
    byDayOfWeek,
    weeklySessions,
    rates: {
      completionPct: demand.bookings ? Math.round((demand.completed / demand.bookings) * 100) : 0,
      noShowPct: demand.bookings ? Math.round((demand.noShows / demand.bookings) * 100) : 0,
      contentionPct: demand.bookings ? Math.round((demand.rejectedContention / demand.bookings) * 100) : 0,
    },
    trend: {
      sessionsChangePct: pctChange(recentSessions, priorSessions),
      energyChangePct: pctChange(recentEnergy, priorEnergy),
    },
    gradeDistribution,
    demand,
    topDepartments: topN(deptMap),
    topVehicles: topN(vehicleMap),
  };
}

const SYSTEM_PROMPT =
  "You are an operations analyst for an EV charging network at an office campus. " +
  "You are given aggregate usage statistics. Give the workplace administrator concise, " +
  "actionable insights. Only use the numbers provided — never invent data. If a signal is " +
  "weak or data is sparse, say so. Be specific and quantitative.";

export function buildInsightPrompt(stats: InsightStats): string {
  const stationsLine = stats.stations
    .map(
      (s) =>
        `- ${s.identity}: ${s.sessions} sessions, ${s.energyKwh} kWh, ~${s.utilizationPct}% utilization, ${s.downtimePct}% downtime (${s.maintenanceHours}h maintenance)`,
    )
    .join("\n");
  const peakLine = stats.peakHours.map((h) => `${h.hour}:00 (${h.sessions})`).join(", ");
  const dowLine = stats.byDayOfWeek.map((d) => `${d.day}:${d.sessions}`).join(", ");
  const deptLine = stats.topDepartments.map((d) => `${d.name} (${d.sessions})`).join(", ") || "n/a";
  const vehLine = stats.topVehicles.map((v) => `${v.name} (${v.sessions})`).join(", ") || "n/a";
  const fmtPct = (v: number | null) => (v === null ? "n/a" : `${v > 0 ? "+" : ""}${v}%`);

  return `Charging network stats for the last ${stats.rangeDays} days:

Overall: ${stats.totalSessions} sessions (${stats.sessionsPerDay}/day), ${stats.totalEnergyKwh} kWh total, avg session ${stats.avgDurationMin} min / ${stats.avgEnergyPerSessionKwh} kWh, ${stats.activeUsers} active users, busiest day ${stats.busiestDay}.
Trend (recent half vs prior half of the window): sessions ${fmtPct(stats.trend.sessionsChangePct)}, energy ${fmtPct(stats.trend.energyChangePct)}.
Sustainability: ~${stats.co2AvoidedKg} kg CO2 avoided vs petrol (estimate).

Per station (utilization = share of hours actively charging):
${stationsLine || "- (no sessions recorded)"}

Busiest hours of day (sessions): ${peakLine || "n/a"}
Sessions by day of week: ${dowLine}

Booking demand & reliability:
- total bookings: ${stats.demand.bookings}
- completion rate: ${stats.rates.completionPct}% (${stats.demand.completed} completed)
- rejected due to contention (unmet demand): ${stats.demand.rejectedContention} (${stats.rates.contentionPct}%)
- no-show rate: ${stats.rates.noShowPct}% (${stats.demand.noShows}); cancelled: ${stats.demand.cancelled}
- transfers accepted: ${stats.transfersAccepted}
- user reliability grades: ${stats.gradeDistribution.good} good, ${stats.gradeDistribution.fair} fair, ${stats.gradeDistribution.low} low

Top departments by usage: ${deptLine}
Top vehicle makes: ${vehLine}

Write insights as short markdown bullets grouped under these headings:
### Peak usage
### Station utilization & imbalance
### Where to add capacity
### Growth trend
### Reliability (no-shows, contention & user grades)
### Sustainability
### Usage patterns
End with a one-line "Bottom line:" recommendation. Keep the whole response under 300 words.`;
}

export async function generateInsightText(stats: InsightStats): Promise<{ text: string; model: string }> {
  const text = await ollamaGenerate(buildInsightPrompt(stats), { system: SYSTEM_PROMPT, temperature: 0.4 });
  return { text, model: OLLAMA_MODEL };
}
