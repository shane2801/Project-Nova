import { db } from "@/lib/db";

// ── Tiers ────────────────────────────────────────────────────────────────────
export type Grade = "good" | "fair" | "low";

export const BASELINE_SCORE = 80;
const GOOD_MIN = 85;
const FAIR_MIN = 60;

export function gradeOf(score: number): Grade {
  if (score >= GOOD_MIN) return "good";
  if (score >= FAIR_MIN) return "fair";
  return "low";
}

export function gradeLabel(grade: Grade): string {
  return grade === "good" ? "Good" : grade === "fair" ? "Fair" : "Low";
}

// Minutes a freed slot is withheld from each grade before they're notified.
// Admin-tunable via booking rules (falls back to these defaults when unset).
export const RELEASE_DELAY_RULE_KEYS: Record<Grade, string> = {
  good: "release_delay_good_minutes",
  fair: "release_delay_fair_minutes",
  low: "release_delay_low_minutes",
};

export const DEFAULT_RELEASE_DELAYS: Record<Grade, number> = { good: 0, fair: 5, low: 10 };

export async function getReleaseDelays(): Promise<Record<Grade, number>> {
  const rules = await db.bookingRule.findMany({
    where: { key: { in: Object.values(RELEASE_DELAY_RULE_KEYS) } },
  });
  const byKey = new Map(rules.map((r) => [r.key, parseInt(r.value, 10)]));
  const read = (g: Grade): number => {
    const v = byKey.get(RELEASE_DELAY_RULE_KEYS[g]);
    return v === undefined || Number.isNaN(v) ? DEFAULT_RELEASE_DELAYS[g] : v;
  };
  return { good: read("good"), fair: read("fair"), low: read("low") };
}

export function gradeBlurb(grade: Grade, delayMin: number): string {
  if (delayMin <= 0) {
    return "You get first pick of freed slots — released chargers are offered to you immediately.";
  }
  const mins = `${delayMin} minute${delayMin === 1 ? "" : "s"}`;
  return grade === "low"
    ? `Freed slots are offered to you ${mins} after higher-rated members. Show up for your bookings to improve.`
    : `Freed slots are offered to you ${mins} after top-rated members.`;
}

// ── Score deltas ─────────────────────────────────────────────────────────────
export const DELTA = {
  noShow: -15, // reserved slot expired unused
  completedCharge: +4, // finished a real charging session
} as const;

const DECAY_STEP = 3; // points pulled toward baseline each week

function clamp(n: number, lo = 0, hi = 100): number {
  return Math.max(lo, Math.min(hi, n));
}

/**
 * Applies a scored event and updates the cached User.score (clamped 0-100).
 * Idempotent when `ref` is provided: an event with the same (type, ref) is
 * applied at most once.
 */
export async function applyScoreEvent(opts: {
  userId: number;
  type: string;
  delta: number;
  reason: string;
  ref?: string;
}): Promise<void> {
  if (opts.ref) {
    const existing = await db.scoreEvent.findFirst({
      where: { type: opts.type, ref: opts.ref },
      select: { id: true },
    });
    if (existing) return;
  }

  const user = await db.user.findUnique({ where: { id: opts.userId }, select: { score: true } });
  if (!user) return;

  const applied = clamp(user.score + opts.delta) - user.score;
  if (applied === 0 && opts.type !== "admin_adjust") {
    // No net change (already at floor/ceiling) — still record for transparency.
  }

  await db.scoreEvent.create({
    data: { userId: opts.userId, type: opts.type, delta: applied, reason: opts.reason, ref: opts.ref ?? null },
  });
  await db.user.update({ where: { id: opts.userId }, data: { score: user.score + applied } });
}

// ── Background maintenance (no-show, completed-charge reward, weekly decay) ───
let lastRunAt = 0;
const RUN_THROTTLE_MS = 60_000;

export async function runGradingMaintenance(): Promise<void> {
  if (Date.now() - lastRunAt < RUN_THROTTLE_MS) return;
  lastRunAt = Date.now();

  const now = new Date();

  // 1. No-shows: a reserved booking whose window has ended, that wasn't a
  //    degraded/pending booking (authPending), and had no real charging session.
  const expired = await db.booking.findMany({
    where: { status: "reserved", authPending: false, endAt: { lt: now } },
    take: 100,
  });
  for (const b of expired) {
    const charged = await db.chargingSession.findFirst({
      where: {
        userId: b.userId,
        startTime: { gte: b.startAt, lt: b.endAt },
      },
      select: { id: true },
    });
    if (charged) continue; // they showed up — not a no-show
    await applyScoreEvent({
      userId: b.userId,
      type: "no_show",
      delta: DELTA.noShow,
      reason: `No-show: ${b.stationIdentity} slot at ${b.startAt.toLocaleString()}`,
      ref: `booking:${b.id}`,
    });
    await db.booking.update({ where: { id: b.id }, data: { status: "no_show" } });
  }

  // 2. Completed real charging sessions → small reward (once per session).
  const completed = await db.chargingSession.findMany({
    where: { source: "real", stopTime: { not: null } },
    orderBy: { id: "desc" },
    take: 200,
    select: { id: true, userId: true, stationIdentity: true },
  });
  for (const s of completed) {
    await applyScoreEvent({
      userId: s.userId,
      type: "completed_charge",
      delta: DELTA.completedCharge,
      reason: `Completed a charge at ${s.stationIdentity}`,
      ref: `session:${s.id}`,
    });
  }

  // 3. Weekly decay toward baseline (forgiving — a bad week heals over time).
  const weekKey = isoWeekKey(now);
  const users = await db.user.findMany({ select: { id: true, score: true } });
  for (const u of users) {
    if (u.score === BASELINE_SCORE) continue;
    const toward = u.score > BASELINE_SCORE ? -1 : 1;
    const step = Math.min(DECAY_STEP, Math.abs(u.score - BASELINE_SCORE)) * toward;
    await applyScoreEvent({
      userId: u.id,
      type: "decay",
      delta: step,
      reason: "Weekly reliability recovery",
      ref: `decay:${u.id}:${weekKey}`,
    });
  }
}

function isoWeekKey(d: Date): string {
  const date = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const dayNum = (date.getUTCDay() + 6) % 7;
  date.setUTCDate(date.getUTCDate() - dayNum + 3);
  const firstThursday = new Date(Date.UTC(date.getUTCFullYear(), 0, 4));
  const week =
    1 + Math.round(((date.getTime() - firstThursday.getTime()) / 86400000 - 3 + ((firstThursday.getUTCDay() + 6) % 7)) / 7);
  return `${date.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}
