"use client";

import { useEffect, useState } from "react";

type Health = {
  degraded: boolean;
  asOf: string | null;
  lastError: string | null;
};

function ageLabel(asOf: string | null): string {
  if (!asOf) return "no recent data";
  const secs = Math.max(0, Math.round((Date.now() - new Date(asOf).getTime()) / 1000));
  if (secs < 60) return `updated ${secs}s ago`;
  const mins = Math.round(secs / 60);
  return `updated ${mins}m ago`;
}

export function DegradedBanner() {
  const [health, setHealth] = useState<Health | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const res = await fetch("/api/csms/health", { cache: "no-store" });
        if (!res.ok) return;
        const json = (await res.json()) as Health;
        if (!cancelled) setHealth(json);
      } catch {
        // network hiccup contacting our own app — ignore, try again next tick
      }
    }
    load();
    const interval = setInterval(load, 15000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, []);

  if (!health?.degraded) return null;

  return (
    <div
      role="status"
      className="sticky top-0 z-50 bg-amber-100 border-b border-amber-300 text-amber-900 px-4 py-2 text-sm flex items-center justify-center gap-2 text-center"
    >
      <span className="relative flex h-2 w-2 shrink-0">
        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-amber-500 opacity-75"></span>
        <span className="relative inline-flex h-2 w-2 rounded-full bg-amber-500"></span>
      </span>
      <span>
        <strong className="font-semibold">Degraded mode:</strong> live station data is
        temporarily unavailable ({ageLabel(health.asOf)}). Bookings still work; live
        charging control is paused and will resume automatically.
      </span>
    </div>
  );
}
