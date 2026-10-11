import { getCsmsHealth } from "@/lib/csms";
import { db } from "@/lib/db";

// Cheap endpoint the degraded-mode banner polls. Does NOT hit the CSMS — reads
// the health tracked by lib/csms.ts plus the age of the cached snapshot.
export async function GET() {
  const health = getCsmsHealth();
  const latest = await db.stationSnapshot.findFirst({
    orderBy: { fetchedAt: "desc" },
    select: { fetchedAt: true },
  });
  return Response.json({
    degraded: !health.reachable,
    asOf: latest?.fetchedAt ?? null,
    lastError: health.lastError,
  });
}
