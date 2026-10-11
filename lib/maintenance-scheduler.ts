import { db } from "@/lib/db";
import { csmsBlockConnector, csmsUnblockConnector } from "@/lib/csms";

const POLL_INTERVAL_MS = 60_000; // every 60 seconds

// globalThis cache survives Next.js dev hot-reload
declare global {
  var __maintenanceSchedulerStarted: boolean | undefined;
}

export function startMaintenanceScheduler() {
  if (globalThis.__maintenanceSchedulerStarted) return;
  globalThis.__maintenanceSchedulerStarted = true;

  console.log("[maintenance-scheduler] starting, polls every 60s");

  runMaintenanceOnce().catch((err) =>
    console.error("[maintenance-scheduler] initial run failed:", err),
  );

  setInterval(() => {
    runMaintenanceOnce().catch((err) =>
      console.error("[maintenance-scheduler] tick failed:", err),
    );
  }, POLL_INTERVAL_MS);
}

/**
 * Applies scheduled maintenance blocks at their startAt and lifts them at endAt.
 * Idempotent — safe to call on every tick or on demand.
 */
export async function runMaintenanceOnce() {
  const now = new Date();

  // 1. Activate: window has started, not yet pushed to the CSMS.
  const toActivate = await db.maintenanceBlock.findMany({
    where: {
      active: true,
      csmsBlocked: false,
      startAt: { lte: now },
      endAt: { gt: now },
    },
  });
  for (const b of toActivate) {
    const reasonText = `${b.reason} (scheduled until ${b.endAt.toLocaleString()})`;
    const result = await csmsBlockConnector(b.stationIdentity, b.connectorId, reasonText);
    if (result.ok) {
      await db.maintenanceBlock.update({ where: { id: b.id }, data: { csmsBlocked: true } });
      console.log(
        `[maintenance-scheduler] activated block ${b.id} (${b.stationIdentity}/${b.connectorId})`,
      );
    } else {
      console.warn(`[maintenance-scheduler] failed to activate block ${b.id}: ${result.error}`);
    }
  }

  // 2. Auto-lift: window has ended.
  const toExpire = await db.maintenanceBlock.findMany({
    where: { active: true, endAt: { lte: now } },
  });
  for (const b of toExpire) {
    if (b.csmsBlocked) {
      const result = await csmsUnblockConnector(b.stationIdentity, b.connectorId);
      if (!result.ok) {
        console.warn(`[maintenance-scheduler] failed to unblock expired block ${b.id}: ${result.error}`);
      }
    }
    await db.maintenanceBlock.update({ where: { id: b.id }, data: { active: false } });
    console.log(
      `[maintenance-scheduler] expired block ${b.id} (${b.stationIdentity}/${b.connectorId})`,
    );
  }
}
