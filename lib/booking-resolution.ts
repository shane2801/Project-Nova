import { db } from "@/lib/db";
import { csmsAuthorizeTag } from "@/lib/csms";
import { notify } from "@/lib/notifications";
import { tenureYears } from "@/lib/tenure";

const NEAR_THRESHOLD_MS = 60 * 60 * 1000; // "< 1 hour away" cutoff
const DEFAULT_NEAR_MIN = 2;
const DEFAULT_FAR_MIN = 5;

/**
 * How long a contention window lasts for a slot starting at `slotStart`, decided
 * when the window opens (`now`). Slots < 1h away use the short window, others the
 * long one. Both durations are admin-configurable booking rules.
 */
export async function getPollWindowMinutes(slotStart: Date, now: Date): Promise<number> {
  const rules = await db.bookingRule.findMany({
    where: { key: { in: ["poll_window_near_minutes", "poll_window_far_minutes"] } },
  });
  const byKey = new Map(rules.map((r) => [r.key, parseInt(r.value, 10)]));
  const near = byKey.get("poll_window_near_minutes");
  const far = byKey.get("poll_window_far_minutes");
  const isNear = slotStart.getTime() - now.getTime() < NEAR_THRESHOLD_MS;
  const val = isNear ? near : far;
  if (val !== undefined && !Number.isNaN(val)) return val;
  return isNear ? DEFAULT_NEAR_MIN : DEFAULT_FAR_MIN;
}

const DEFAULT_MAINTENANCE_BUFFER_SLOTS = 1;

/** Admin-configurable number of hourly slots suspended after a maintenance block. */
export async function getMaintenanceBufferSlots(): Promise<number> {
  const rule = await db.bookingRule.findUnique({ where: { key: "maintenance_buffer_slots" } });
  const val = parseInt(rule?.value ?? "", 10);
  return Number.isNaN(val) ? DEFAULT_MAINTENANCE_BUFFER_SLOTS : Math.max(0, val);
}

function slotKey(b: { stationIdentity: string; connectorId: number; startAt: Date }): string {
  return `${b.stationIdentity}|${b.connectorId}|${b.startAt.toISOString()}`;
}

/**
 * Winner ordering for contenders on the same slot:
 *   1. higher reliability score
 *   2. longer Accenture tenure (earlier joinedAt)
 *   3. earlier request (createdAt)
 */
function pickWinnerFirst(
  a: { user: { score: number; joinedAt: Date | null }; createdAt: Date },
  b: { user: { score: number; joinedAt: Date | null }; createdAt: Date },
): number {
  if (a.user.score !== b.user.score) return b.user.score - a.user.score;
  const at = tenureYears(a.user.joinedAt) ?? -1;
  const bt = tenureYears(b.user.joinedAt) ?? -1;
  if (at !== bt) return bt - at;
  return a.createdAt.getTime() - b.createdAt.getTime();
}

/**
 * Resolves every pending booking whose contention window has closed. Groups by
 * slot, promotes the winner to `reserved` (authorizing the CSMS tag, deferred if
 * the CSMS is down), and rejects the rest with a notification. Idempotent —
 * resolved bookings leave `pending`, so they aren't reprocessed.
 */
let lastRunAt = 0;
const RUN_THROTTLE_MS = 10_000;

export async function resolvePendingBookings(): Promise<void> {
  if (Date.now() - lastRunAt < RUN_THROTTLE_MS) return;
  lastRunAt = Date.now();

  const now = new Date();
  const due = await db.booking.findMany({
    where: { status: "pending", resolveAt: { lte: now } },
    include: { user: { select: { id: true, name: true, rfidTag: true, score: true, joinedAt: true } } },
  });
  if (due.length === 0) return;

  // Group contenders by slot.
  const groups = new Map<string, typeof due>();
  for (const b of due) {
    const key = slotKey(b);
    const arr = groups.get(key);
    if (arr) arr.push(b);
    else groups.set(key, [b]);
  }

  for (const contenders of groups.values()) {
    const sample = contenders[0];

    // If the slot was already taken (e.g. admin-created booking), reject all.
    const alreadyTaken = await db.booking.findFirst({
      where: {
        stationIdentity: sample.stationIdentity,
        connectorId: sample.connectorId,
        status: { in: ["reserved", "active"] },
        AND: [{ startAt: { lt: sample.endAt } }, { endAt: { gt: sample.startAt } }],
      },
      select: { id: true },
    });

    const ordered = [...contenders].sort(pickWinnerFirst);
    const winner = alreadyTaken ? null : ordered[0];
    const losers = ordered.filter((b) => b.id !== winner?.id);

    if (winner) {
      await db.booking.update({ where: { id: winner.id }, data: { status: "reserved", resolveAt: null } });
      // Authorize the tag on the CSMS; if it's unreachable, defer (degraded mode).
      try {
        await csmsAuthorizeTag({
          idTag: winner.user.rfidTag,
          validFrom: winner.startAt,
          validTo: winner.endAt,
          stationIdentity: winner.stationIdentity,
        });
      } catch {
        await db.booking.update({ where: { id: winner.id }, data: { authPending: true } });
      }
      await notify({
        userId: winner.user.id,
        type: "booking_created",
        title: "Booking confirmed",
        body: `${winner.stationIdentity} · Connector ${winner.connectorId} · ${winner.startAt.toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" })}`,
        data: { bookingId: winner.id, stationIdentity: winner.stationIdentity, connectorId: winner.connectorId },
      });
    }

    for (const loser of losers) {
      await db.booking.update({ where: { id: loser.id }, data: { status: "rejected", resolveAt: null } });
      await notify({
        userId: loser.user.id,
        type: "booking_rejected",
        title: "Booking not confirmed",
        body: `Unfortunately ${loser.stationIdentity} · ${loser.startAt.toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" })} went to a member with a higher reliability score. We hope you find another slot that works for you!`,
        data: { bookingId: loser.id, stationIdentity: loser.stationIdentity, connectorId: loser.connectorId },
      });
    }
  }
}
