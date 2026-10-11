import { db } from "@/lib/db";
import { csmsStations, csmsConnectors, getCsmsHealth } from "@/lib/csms";
import { retryPendingBookingAuth } from "@/lib/booking-auth";

const POLL_INTERVAL_MS = 30_000; // refresh cache every 30s
const REFRESH_THROTTLE_MS = 5_000; // don't hammer the CSMS on bursty requests

let lastRefreshAt = 0;

// Survive Next.js dev hot-reload
declare global {
  var __stationCachePollerStarted: boolean | undefined;
}

export function startStationCachePoller() {
  if (globalThis.__stationCachePollerStarted) return;
  globalThis.__stationCachePollerStarted = true;

  console.log("[station-cache] starting, polls every 30s");

  tick().catch((err) => console.error("[station-cache] initial run failed:", err));
  setInterval(() => {
    tick().catch((err) => console.error("[station-cache] tick failed:", err));
  }, POLL_INTERVAL_MS);
}

// One reconciliation pass: refresh the cache and replay any deferred bookings.
async function tick() {
  await refreshStationCacheOnce();
  await retryPendingBookingAuth();
}

export type CachedConnector = {
  connectorId: number;
  status: string;
  errorCode: string;
  updatedAt: string;
};

/**
 * Pulls live station+connector state from the CSMS and upserts it into
 * StationSnapshot. Returns true on success. On CSMS failure it returns false and
 * leaves the previous snapshot untouched (so the app keeps serving last-known-good).
 */
export async function refreshStationCacheOnce(opts?: { throttle?: boolean }): Promise<boolean> {
  if (opts?.throttle && Date.now() - lastRefreshAt < REFRESH_THROTTLE_MS) {
    return true; // refreshed very recently — treat as fresh
  }

  let stations;
  try {
    stations = await csmsStations();
  } catch {
    return false; // CSMS unreachable — keep last snapshot
  }

  const withConnectors = await Promise.all(
    stations.map(async (s) => ({
      s,
      connectors: await csmsConnectors(s.identity).catch(() => []),
    })),
  );

  const fetchedAt = new Date();
  for (const { s, connectors } of withConnectors) {
    const connectorJson: CachedConnector[] = connectors.map((c) => ({
      connectorId: c.connector_id,
      status: c.status,
      errorCode: c.error_code,
      updatedAt: c.updated_at,
    }));
    const data = {
      location: s.location ?? null,
      vendor: s.vendor ?? null,
      model: s.model ?? null,
      connected: s.connected,
      connectors: connectorJson,
      fetchedAt,
    };
    await db.stationSnapshot.upsert({
      where: { identity: s.identity },
      create: { identity: s.identity, ...data },
      update: data,
    });
  }

  lastRefreshAt = Date.now();
  return true;
}

/**
 * Reads the cached network status for the UI. Shape matches what the CSMS live
 * endpoint returned, plus `degraded` (CSMS currently unreachable) and `asOf`.
 */
export async function getCachedNetworkStatus() {
  const rows = await db.stationSnapshot.findMany({ orderBy: { identity: "asc" } });
  const asOf = rows.reduce<Date | null>(
    (acc, r) => (!acc || r.fetchedAt > acc ? r.fetchedAt : acc),
    null,
  );
  const degraded = !getCsmsHealth().reachable;

  return {
    stations: rows.map((r) => ({
      identity: r.identity,
      location: r.location,
      vendor: r.vendor,
      model: r.model,
      connected: r.connected,
      connectors: (r.connectors as unknown as CachedConnector[]) ?? [],
    })),
    fetchedAt: (asOf ?? new Date()).toISOString(),
    asOf: asOf ? asOf.toISOString() : null,
    degraded,
  };
}
