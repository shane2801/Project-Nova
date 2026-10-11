import { requireAdmin } from "@/lib/admin-guard";
import { db } from "@/lib/db";
import { getTariffs, sessionCostMur } from "@/lib/tariff";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  await requireAdmin();
  const { id } = await params;
  const session = await db.chargingSession.findUnique({
    where: { id: parseInt(id, 10) },
  });
  if (!session) return Response.json({ error: "Not found" }, { status: 404 });

  const tariffs = await getTariffs();
  const costMur = sessionCostMur(session.energyWh, session.startTime, tariffs);

  const booking = await db.booking.findFirst({
    where: {
      userId: session.userId,
      stationIdentity: session.stationIdentity,
      startAt: { lte: session.startTime },
      endAt: { gte: session.startTime },
    },
  });

  return Response.json({
    session: { ...session, costMur },
    booking: booking
      ? {
          id: booking.id,
          startAt: booking.startAt,
          endAt: booking.endAt,
          status: booking.status,
        }
      : null,
  });
}