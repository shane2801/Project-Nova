import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { SLOT_START_HOUR, SLOT_END_HOUR } from "@/lib/slots";
import { getPollWindowMinutes, getMaintenanceBufferSlots } from "@/lib/booking-resolution";


export async function POST(req: Request) {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "Not signed in" }, { status: 401 });

  const body = await req.json();
const { stationIdentity, connectorId, startAt: startAtIso } = body;
if (!stationIdentity) {
  return Response.json({ error: "stationIdentity required" }, { status: 400 });
}
if (typeof connectorId !== "number" || connectorId < 1) {
  return Response.json({ error: "connectorId required" }, { status: 400 });
}


  // Parse requested start time
  const startAt = startAtIso ? new Date(startAtIso) : nextRoundHour(new Date());
  if (isNaN(startAt.getTime())) {
    return Response.json({ error: "Invalid startAt" }, { status: 400 });
  }
  const endAt = new Date(startAt.getTime() + 60 * 60 * 1000);
  const now = new Date();

  // Same-day only
  const startOfToday = new Date(now); startOfToday.setHours(0, 0, 0, 0);
  const endOfToday = new Date(startOfToday); endOfToday.setDate(endOfToday.getDate() + 1);
  if (startAt < startOfToday || startAt >= endOfToday) {
    return Response.json({ error: "Bookings are for today only." }, { status: 400 });
  }

  // Within 8am–10pm
  const hour = startAt.getHours();
  if (hour < SLOT_START_HOUR || hour >= SLOT_END_HOUR) {
    return Response.json({ error: `Slots are between ${SLOT_START_HOUR}:00 and ${SLOT_END_HOUR}:00.` }, { status: 400 });
  }

  // Not in the past
  if (endAt <= now) {
    return Response.json({ error: "Cannot book a slot that's already over." }, { status: 400 });
  }

  // Daily quota
  const dailyMinutesRule = await db.bookingRule.findUnique({
    where: { key: "daily_minutes_per_user" },
  });
  const dailyCap = parseInt(dailyMinutesRule?.value ?? "60", 10);

  const existing = await db.booking.findMany({
    where: {
      userId: user.id,
      startAt: { gte: startOfToday, lt: endOfToday },
      // Pending requests count toward the cap while in flight; freed if rejected.
      status: { in: ["pending", "reserved", "active", "completed"] },
    },
  });
  const minutesUsed = existing.reduce(
    (acc, b) => acc + (b.endAt.getTime() - b.startAt.getTime()) / 60000,
    0
  );
  if (minutesUsed + 60 > dailyCap) {
    return Response.json(
      { error: `Daily cap of ${dailyCap}min already used (${minutesUsed}min booked).` },
      { status: 400 }
    );
  }

  // Reject slots under maintenance or within its post-maintenance buffer.
  const bufferMs = (await getMaintenanceBufferSlots()) * 60 * 60 * 1000;
  const activeBlocks = await db.maintenanceBlock.findMany({
    where: { active: true, stationIdentity, connectorId },
  });
  const blockedByMaintenance = activeBlocks.find(
    (b) =>
      (b.startAt < endAt && b.endAt > startAt) || // overlaps the maintenance window
      (startAt >= b.endAt && startAt.getTime() < b.endAt.getTime() + bufferMs) // in buffer
  );
  if (blockedByMaintenance) {
    const inBuffer = startAt >= blockedByMaintenance.endAt;
    return Response.json(
      {
        error: inBuffer
          ? "That slot is suspended as a buffer after scheduled maintenance."
          : "That slot is under maintenance.",
      },
      { status: 409 }
    );
  }

  // Slot already won by someone → it's taken, reject immediately.
  const taken = await db.booking.findFirst({
    where: {
      stationIdentity,
      connectorId,
      status: { in: ["reserved", "active"] },
      AND: [{ startAt: { lt: endAt } }, { endAt: { gt: startAt } }],
    },
  });
  if (taken) {
    return Response.json({ error: "That slot is already booked." }, { status: 409 });
  }

  // Already have a pending request for this slot → don't duplicate.
  const dupPending = await db.booking.findFirst({
    where: {
      userId: user.id,
      stationIdentity,
      connectorId,
      status: "pending",
      AND: [{ startAt: { lt: endAt } }, { endAt: { gt: startAt } }],
    },
  });
  if (dupPending) {
    return Response.json({ error: "You already have a pending request for this slot." }, { status: 409 });
  }

  // Bookings aren't reserved instantly. A request joins a short contention window
  // for its slot; when the window closes, the resolver picks the winner by
  // reliability score (then tenure). Join an open window if one exists, else open
  // one (2 min for slots <1h away, 5 min otherwise — both admin-configurable).
  const openWindow = await db.booking.findFirst({
    where: {
      stationIdentity,
      connectorId,
      status: "pending",
      AND: [{ startAt: { lt: endAt } }, { endAt: { gt: startAt } }],
    },
    orderBy: { resolveAt: "asc" },
    select: { resolveAt: true },
  });

  let resolveAt: Date;
  if (openWindow?.resolveAt) {
    resolveAt = openWindow.resolveAt;
  } else {
    const windowMin = await getPollWindowMinutes(startAt, now);
    // Never resolve later than the slot start.
    resolveAt = new Date(Math.min(now.getTime() + windowMin * 60_000, startAt.getTime()));
  }

  const booking = await db.booking.create({
    data: {
      userId: user.id,
      stationIdentity,
      connectorId,
      startAt,
      endAt,
      status: "pending",
      resolveAt,
    },
  });

  return Response.json({
    ok: true,
    bookingId: booking.id,
    status: "pending",
    resolveAt: resolveAt.toISOString(),
  });
}

function nextRoundHour(d: Date) {
  const out = new Date(d);
  out.setMinutes(0, 0, 0);
  if (out <= d) out.setHours(out.getHours() + 1);
  return out;
}