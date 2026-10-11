import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { csmsRevokeTag } from "@/lib/csms";
import { notifyAllAdmins, notifySlotAvailable } from "@/lib/notifications";
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "Not signed in" }, { status: 401 });

  const { id } = await params;
  const bookingId = parseInt(id, 10);
  const booking = await db.booking.findUnique({ where: { id: bookingId }, include: { user: true } });
  if (!booking) return Response.json({ error: "Not found" }, { status: 404 });
  if (booking.userId !== user.id && user.role !== "admin") {
    return Response.json({ error: "Forbidden" }, { status: 403 });
  }
  // A pending request can be withdrawn (→ cancelled); a confirmed booking is
  // released (→ released, frees the slot and notifies others).
  const isPending = booking.status === "pending";
  if (booking.status !== "reserved" && !isPending) {
    return Response.json({ error: `Cannot release a ${booking.status} booking` }, { status: 400 });
  }

  await db.booking.update({
    where: { id: bookingId },
    data: { status: isPending ? "cancelled" : "released", resolveAt: null },
  });
  await csmsRevokeTag(booking.user.rfidTag).catch(() => {});

  // Withdrawing a pending request doesn't free a confirmed slot — skip the rest.
  if (isPending) {
    return Response.json({ ok: true });
  }
// Notify all admins
await notifyAllAdmins({
  type: "admin_user_released",
  title: "User released a booking",
  body: `${user.name} released their ${booking.stationIdentity} booking (${booking.startAt.toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" })})`,
  data: {
    bookingId: booking.id,
    stationIdentity: booking.stationIdentity,
    connectorId: booking.connectorId,
    byUserId: user.id,
    byUserName: user.name,
  },
});

  // Announce the freed slot to other members, staggered by reliability grade
  // (Good first, then Fair +5min, Low +10min). Only if the window is still ahead.
  if (booking.endAt > new Date()) {
    await notifySlotAvailable(booking).catch(() => {});
  }

  return Response.json({ ok: true });
}