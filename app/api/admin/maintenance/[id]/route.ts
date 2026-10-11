import { requireAdmin } from "@/lib/admin-guard";
import { db } from "@/lib/db";
import { csmsUnblockConnector } from "@/lib/csms";

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  await requireAdmin();
  const { id } = await params;
  const blockId = parseInt(id, 10);

  const block = await db.maintenanceBlock.findUnique({ where: { id: blockId } });
  if (!block) return Response.json({ error: "Block not found" }, { status: 404 });
  if (!block.active) return Response.json({ error: "Block already lifted" }, { status: 400 });

  // Try CSMS unblock (best effort)
  if (block.csmsBlocked) {
    const result = await csmsUnblockConnector(block.stationIdentity, block.connectorId);
    if (!result.ok) console.warn("CSMS unblock failed:", result.error);
  }

  await db.maintenanceBlock.update({
    where: { id: blockId },
    data: { active: false },
  });

  return Response.json({ ok: true });
}

// Extend an active maintenance block's end time.
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  await requireAdmin();
  const { id } = await params;
  const blockId = parseInt(id, 10);

  const block = await db.maintenanceBlock.findUnique({ where: { id: blockId } });
  if (!block) return Response.json({ error: "Block not found" }, { status: 404 });
  if (!block.active) return Response.json({ error: "Cannot extend a lifted or expired block" }, { status: 400 });

  const body = await req.json().catch(() => ({}));
  const newEnd = new Date(body?.endAt);
  if (isNaN(newEnd.getTime())) {
    return Response.json({ error: "Invalid endAt" }, { status: 400 });
  }
  const now = new Date();
  if (newEnd <= block.endAt) {
    return Response.json({ error: "New end must be later than the current end" }, { status: 400 });
  }
  if (newEnd <= now) {
    return Response.json({ error: "New end must be in the future" }, { status: 400 });
  }

  // A booking in the extended window blocks the extension — cancel it first.
  const conflict = await db.booking.findFirst({
    where: {
      stationIdentity: block.stationIdentity,
      connectorId: block.connectorId,
      status: { in: ["pending", "reserved", "active"] },
      AND: [{ startAt: { lt: newEnd } }, { endAt: { gt: block.startAt } }],
    },
    include: { user: { select: { name: true } } },
  });
  if (conflict) {
    return Response.json(
      { error: `Conflicts with a booking by ${conflict.user.name}. Cancel that booking first.` },
      { status: 409 }
    );
  }

  const updated = await db.maintenanceBlock.update({
    where: { id: blockId },
    data: { endAt: newEnd },
  });
  // No CSMS action needed: the connector is already (or will be) blocked; the
  // scheduler now simply lifts it at the later endAt.
  return Response.json({ ok: true, block: updated });
}