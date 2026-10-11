import { refreshStationCacheOnce, getCachedNetworkStatus } from "@/lib/station-cache";
import { startStationCachePoller } from "@/lib/station-cache";

// Ensure the poller is running even if instrumentation didn't kick it (dev safety)
startStationCachePoller();

export async function GET() {
  // Best-effort live refresh (throttled). On CSMS failure this is a no-op and we
  // fall back to the last-known-good snapshot, flagged degraded — never a 503.
  await refreshStationCacheOnce({ throttle: true });
  const payload = await getCachedNetworkStatus();
  return Response.json(payload);
}
