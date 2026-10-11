const CSMS_BASE = process.env.CSMS_BASE_URL ?? "http://localhost:3000/api";

// ── Resilience: timeout + circuit breaker + health tracking ──────────────────
const FETCH_TIMEOUT_MS = 4000;
const BREAKER_THRESHOLD = 3; // consecutive failures before the breaker opens
const BREAKER_COOLDOWN_MS = 15_000; // how long to fail fast before probing again

export type CsmsHealth = {
  reachable: boolean;
  lastOkAt: string | null;
  lastError: string | null;
  consecutiveFailures: number;
  breakerOpenUntil: number | null;
};

// Survive Next.js dev hot-reload
const globalForCsms = globalThis as unknown as { __csmsHealth?: CsmsHealth };
const health: CsmsHealth =
  globalForCsms.__csmsHealth ??
  (globalForCsms.__csmsHealth = {
    reachable: true,
    lastOkAt: null,
    lastError: null,
    consecutiveFailures: 0,
    breakerOpenUntil: null,
  });

export function getCsmsHealth(): CsmsHealth {
  return { ...health };
}

export class CsmsUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CsmsUnavailableError";
  }
}

function recordOk() {
  health.reachable = true;
  health.lastOkAt = new Date().toISOString();
  health.lastError = null;
  health.consecutiveFailures = 0;
  health.breakerOpenUntil = null;
}

function recordFail(err: unknown) {
  health.consecutiveFailures += 1;
  health.lastError = err instanceof Error ? err.message : String(err);
  if (health.consecutiveFailures >= BREAKER_THRESHOLD) {
    health.reachable = false;
    health.breakerOpenUntil = Date.now() + BREAKER_COOLDOWN_MS;
  }
}

// Central fetch wrapper. Applies a timeout, fails fast while the breaker is open,
// and records reachability. Receiving any HTTP response (even 4xx/5xx) counts as
// "reachable"; only network errors/timeouts count as failures.
async function csmsFetch(path: string, init?: RequestInit): Promise<Response> {
  if (health.breakerOpenUntil && Date.now() < health.breakerOpenUntil) {
    throw new CsmsUnavailableError("CSMS circuit open (failing fast)");
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(`${CSMS_BASE}${path}`, { ...init, signal: ctrl.signal });
    recordOk();
    return res;
  } catch (err) {
    recordFail(err);
    throw new CsmsUnavailableError(
      `CSMS request failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  } finally {
    clearTimeout(timer);
  }
}

type Station = {
  id: number;
  identity: string;
  vendor: string;
  model: string;
  location: string | null;
  last_seen: string;
  connected: boolean;
};

type Connector = {
  connector_id: number;
  status: string;
  error_code: string;
  updated_at: string;
};

type Session = {
  id: number;
  transaction_id: number;
  station_identity: string;
  connector_id: number;
  id_tag: string;
  start_time: string;
  stop_time: string | null;
  meter_start: number;
  meter_stop: number | null;
  energy_wh: number | null;
  stop_reason: string | null;
  status: "Active" | "Completed";
};


type MeterValue = {
  id: number;
  session_id: number;
  station_identity: string;
  connector_id: number;
  timestamp: string;
  measurand: string;
  value: number;
  unit: string;
};

export type SessionDetail = {
  id: number;
  station_identity: string;
  connector_id: number;
  id_tag: string;
  start_time: string;
  stop_time: string | null;
  meter_start: number;
  meter_stop: number | null;
  energy_wh: number | null;
  status: string;
  meter_values: {
    timestamp: string;
    measurand: string;
    value: number;
    unit: string;
  }[];
};


export async function csmsSessionDetail(sessionId: number): Promise<SessionDetail | null> {
  const res = await csmsFetch(`/sessions/${sessionId}`, { cache: "no-store" });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`CSMS sessions/${sessionId} failed: ${res.status}`);
  return res.json();
}

export async function csmsStations(): Promise<Station[]> {
  const res = await csmsFetch(`/stations`, { cache: "no-store" });
  if (!res.ok) throw new Error(`CSMS stations failed: ${res.status}`);
  return res.json();
}

export async function csmsConnectors(identity: string): Promise<Connector[]> {
  const res = await csmsFetch(`/stations/${identity}/connectors`, {
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`CSMS connectors failed: ${res.status}`);
  return res.json();
}

export async function csmsAuthorizeTag(input: {
  idTag: string;
  validFrom: Date;
  validTo: Date;
  stationIdentity?: string;
}) {
  const res = await csmsFetch(`/auth/tags`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      idTag: input.idTag,
      validFrom: input.validFrom.toISOString(),
      validTo: input.validTo.toISOString(),
      stationIdentity: input.stationIdentity,
    }),
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`CSMS auth/tags failed: ${res.status} ${body}`);
  }
  return res.json();
}

export async function csmsRevokeTag(idTag: string) {
  const res = await csmsFetch(`/auth/tags/${idTag}`, {
    method: "DELETE",
  });
  if (!res.ok && res.status !== 404) {
    throw new Error(`CSMS revoke failed: ${res.status}`);
  }
}

export async function csmsSessions(params: {
  idTag?: string;
  station?: string;
  status?: "Active" | "Completed";
  from?: Date;
  to?: Date;
}): Promise<Session[]> {
  const qs = new URLSearchParams();
  if (params.idTag) qs.set("idTag", params.idTag);
  if (params.station) qs.set("station", params.station);
  if (params.status) qs.set("status", params.status);
  if (params.from) qs.set("from", params.from.toISOString());
  if (params.to) qs.set("to", params.to.toISOString());
  const res = await csmsFetch(`/sessions?${qs.toString()}`, {
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`CSMS sessions failed: ${res.status}`);
  return res.json();
}

export async function csmsRemoteStop(identity: string, transactionId: number) {
  const res = await csmsFetch(`/stations/${identity}/remote-stop`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ transactionId }),
  });
  if (!res.ok) throw new Error(`CSMS remote-stop failed: ${res.status}`);
  return res.json();
}

type CsmsResult = { ok: boolean; error?: string };

// Block a connector for maintenance. Built off the single CSMS_BASE above so the
// URL is consistent everywhere (previously the unblock route added an extra /api).
export async function csmsBlockConnector(
  identity: string,
  connectorId: number,
  reason: string,
): Promise<CsmsResult> {
  const path = `/stations/${identity}/connectors/${connectorId}/block`;
  try {
    const res = await csmsFetch(path, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason }),
    });
    if (res.ok) return { ok: true };
    const body = await res.text().catch(() => "");
    return { ok: false, error: `CSMS ${res.status}: ${body.slice(0, 200)}` };
  } catch (err: any) {
    return { ok: false, error: `Network: ${err?.message ?? String(err)}` };
  }
}

export async function csmsUnblockConnector(
  identity: string,
  connectorId: number,
): Promise<CsmsResult> {
  const path = `/stations/${identity}/connectors/${connectorId}/block`;
  try {
    const res = await csmsFetch(path, { method: "DELETE" });
    if (res.ok || res.status === 404) return { ok: true };
    const body = await res.text().catch(() => "");
    return { ok: false, error: `CSMS ${res.status}: ${body.slice(0, 200)}` };
  } catch (err: any) {
    return { ok: false, error: `Network: ${err?.message ?? String(err)}` };
  }
}

