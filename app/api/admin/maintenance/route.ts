import { requireAdmin } from "@/lib/admin-guard";
import { db } from "@/lib/db";
import { csmsBlockConnector } from "@/lib/csms";
import { startMaintenanceScheduler, runMaintenanceOnce } from "@/lib/maintenance-scheduler";

// Kick the singleton on first load (idempotent)
startMaintenanceScheduler();

export async function GET(req: Request) {
  await requireAdmin();

  // Safety net: also run the scheduler on every list, in case the singleton died
  // (idempotent — activates/lifts based on startAt/endAt vs now)
  runMaintenanceOnce().catch(() => null);
  const url = new URL(req.url);
  const stationIdentity = url.searchParams.get("stationIdentity");
  const activeOnly = url.searchParams.get("activeOnly") !== "false";

  const where: any = {};
  if (stationIdentity) where.stationIdentity = stationIdentity;
  if (activeOnly) where.active = true;

  const blocks = await db.maintenanceBlock.findMany({
    where,
    include: { createdBy: { select: { name: true, email: true } } },
    orderBy: { startAt: "desc" },
    take: 100,
  });

  return Response.json({ blocks });
}

export async function POST(req: Request) {
  const admin = await requireAdmin();
  const body = await req.json();
  const { stationIdentity, connectorId, startAt: startAtIso, endAt: endAtIso, reason } = body;

  if (!stationIdentity) return Response.json({ error: "stationIdentity required" }, { status: 400 });
  if (typeof connectorId !== "number") return Response.json({ error: "connectorId required" }, { status: 400 });
  if (!startAtIso || !endAtIso) return Response.json({ error: "startAt and endAt required" }, { status: 400 });
  if (!reason?.trim()) return Response.json({ error: "reason required" }, { status: 400 });

  const startAt = new Date(startAtIso);
  const endAt = new Date(endAtIso);
  if (isNaN(startAt.getTime()) || isNaN(endAt.getTime())) {
    return Response.json({ error: "Invalid dates" }, { status: 400 });
  }
  if (endAt <= startAt) {
    return Response.json({ error: "endAt must be after startAt" }, { status: 400 });
  }

  // Check for booking conflicts
  const bookingConflict = await db.booking.findFirst({
    where: {
      stationIdentity,
      connectorId,
      status: { in: ["reserved", "active"] },
      AND: [{ startAt: { lt: endAt } }, { endAt: { gt: startAt } }],
    },
    include: { user: { select: { name: true } } },
  });
  if (bookingConflict) {
    return Response.json({
      error: `Conflicts with booking by ${bookingConflict.user.name}. Cancel that booking first.`,
    }, { status: 409 });
  }

  // Only push the block to the CSMS if its window is active right now. Future
  // blocks are applied by the maintenance scheduler when startAt arrives, and
  // lifted when endAt passes.
  const now = new Date();
  const activeNow = startAt <= now && endAt > now;

  let csmsBlocked = false;
  let csmsError: string | null = null;
  if (activeNow) {
    const result = await csmsBlockConnector(
      stationIdentity,
      connectorId,
      `${reason.trim()} (scheduled until ${endAt.toLocaleString()})`,
    );
    csmsBlocked = result.ok;
    if (!result.ok) {
      csmsError = result.error ?? "CSMS did not block the connector";
      console.error("CSMS block failed:", csmsError);
    }
  }

  const block = await db.maintenanceBlock.create({
    data: {
      stationIdentity,
      connectorId,
      startAt,
      endAt,
      reason: reason.trim(),
      createdByUserId: admin.id,
      csmsBlocked,
      active: true,
    },
  });

  return Response.json({
    ok: true,
    block,
    csmsBlocked,
    warning: activeNow
      ? csmsBlocked
        ? null
        : csmsError ?? "CSMS did not block the connector"
      : `Scheduled — connector will be blocked at ${startAt.toLocaleString()}`,
  });
}