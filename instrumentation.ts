// Runs once when the Next.js server boots. Start the background pollers here so
// they don't depend on a specific route being hit first (the notification and
// maintenance schedulers were previously only kicked lazily on first request).
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { startNotificationScheduler } = await import("@/lib/notification-scheduler");
    const { startMaintenanceScheduler } = await import("@/lib/maintenance-scheduler");
    const { startStationCachePoller } = await import("@/lib/station-cache");
    startNotificationScheduler();
    startMaintenanceScheduler();
    startStationCachePoller();
  }
}
