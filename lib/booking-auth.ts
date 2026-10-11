import { db } from "@/lib/db";
import { csmsAuthorizeTag } from "@/lib/csms";

/**
 * Replays CSMS tag authorizations for bookings whose authorization was deferred
 * because the CSMS was unreachable at booking time (booking.authPending). Only
 * bookings whose window hasn't ended yet are worth retrying. Called on each
 * reconciliation tick (see lib/station-cache.ts) and best-effort per booking.
 */
export async function retryPendingBookingAuth(): Promise<void> {
  const now = new Date();
  const pending = await db.booking.findMany({
    where: {
      authPending: true,
      status: { in: ["reserved", "active"] },
      endAt: { gt: now },
    },
    include: { user: true },
    take: 50,
  });

  for (const b of pending) {
    try {
      await csmsAuthorizeTag({
        idTag: b.user.rfidTag,
        validFrom: b.startAt,
        validTo: b.endAt,
        stationIdentity: b.stationIdentity,
      });
      await db.booking.update({ where: { id: b.id }, data: { authPending: false } });
      console.log(`[booking-auth] authorized deferred booking ${b.id}`);
    } catch {
      // CSMS still unavailable — leave authPending and retry next tick.
    }
  }
}
