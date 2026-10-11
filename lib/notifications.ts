import { db } from "@/lib/db";
import { gradeOf, getReleaseDelays } from "@/lib/grading";

export type NotificationType =
  | "booking_created"
  | "booking_created_by_admin"
  | "booking_cancelled_by_admin"
  | "transfer_invited"
  | "transfer_accepted"
  | "transfer_declined"
  | "session_start_soon"
  | "session_end_soon"
  | "transfer_cutoff"
  | "force_stopped"
  | "admin_user_released"
  | "admin_user_transferred"
  | "admin_user_no_show"
  | "slot_available"
  | "booking_rejected";

export type NotificationData = {
  bookingId?: number;
  transferId?: number;
  stationIdentity?: string;
  connectorId?: number;
  byUserId?: number;
  byUserName?: string;
};

export async function notify(opts: {
  userId: number;
  type: NotificationType;
  title: string;
  body: string;
  data?: NotificationData;
  deliverAt?: Date;
}) {
  await db.notification.create({
    data: {
      userId: opts.userId,
      type: opts.type,
      title: opts.title,
      body: opts.body,
      data: opts.data ? JSON.stringify(opts.data) : null,
      deliverAt: opts.deliverAt ?? null,
    },
  });
}

/**
 * Announces a freed slot to eligible members, staggered by reliability grade:
 * Good now, Fair +5min, Low +10min (see lib/grading.ts). Recipients are all
 * other users who don't already have a booking overlapping the freed window.
 */
export async function notifySlotAvailable(booking: {
  id: number;
  userId: number;
  stationIdentity: string;
  connectorId: number;
  startAt: Date;
  endAt: Date;
}) {
  // Users with an overlapping booking for that slot can't take it — exclude them.
  const conflicting = await db.booking.findMany({
    where: {
      status: { in: ["reserved", "active"] },
      startAt: { lt: booking.endAt },
      endAt: { gt: booking.startAt },
    },
    select: { userId: true },
  });
  const excluded = new Set<number>([booking.userId, ...conflicting.map((c) => c.userId)]);

  const candidates = await db.user.findMany({
    where: { id: { notIn: [...excluded] } },
    select: { id: true, score: true },
  });
  if (candidates.length === 0) return;

  const delays = await getReleaseDelays();
  const now = Date.now();
  const when = booking.startAt.toLocaleString([], {
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
  });

  await db.notification.createMany({
    data: candidates.map((u) => {
      const delayMin = delays[gradeOf(u.score)];
      return {
        userId: u.id,
        type: "slot_available" as NotificationType,
        title: "A charging slot just opened up",
        body: `${booking.stationIdentity} · Connector ${booking.connectorId} · ${when} is now available. Open the app to reserve your spot.`,
        data: JSON.stringify({
          bookingId: booking.id,
          stationIdentity: booking.stationIdentity,
          connectorId: booking.connectorId,
        }),
        deliverAt: delayMin > 0 ? new Date(now + delayMin * 60_000) : null,
      };
    }),
  });
}

// Send a notification to every admin in the system
export async function notifyAllAdmins(opts: {
  type: NotificationType;
  title: string;
  body: string;
  data?: NotificationData;
}) {
  const admins = await db.user.findMany({
    where: { role: "admin" },
    select: { id: true },
  });
  if (admins.length === 0) return;
  await db.notification.createMany({
    data: admins.map((a) => ({
      userId: a.id,
      type: opts.type,
      title: opts.title,
      body: opts.body,
      data: opts.data ? JSON.stringify(opts.data) : null,
    })),
  });
}