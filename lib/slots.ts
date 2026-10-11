export type SlotState = "available" | "booked" | "past" | "live" | "blocked" | "suspended";

export type Slot = {
  hour: number;
  startAt: Date;
  endAt: Date;
  state: SlotState;
  bookedBy?: string;
  blockReason?: string;
};

export const SLOT_START_HOUR = 8;
export const SLOT_END_HOUR = 22;

const IN_USE_STATUSES = ["Charging", "Preparing", "Finishing", "SuspendedEVSE", "SuspendedEV"];

type BookingForSlots = {
  startAt: Date | string;
  endAt: Date | string;
  status: string;
  connectorId?: number;
  user?: { name: string };
};

type BlockForSlots = {
  startAt: Date | string;
  endAt: Date | string;
  connectorId: number;
  reason: string;
};

export function computeSlots(opts: {
  now: Date;
  bookings: BookingForSlots[];
  blocks?: BlockForSlots[];
  stationIdentity: string;
  connectorId?: number;
  connectorStatus?: string;
  // Slots to suspend immediately AFTER a maintenance block, as a buffer in case
  // the work overruns. Defaults to 1. Admin-configurable (maintenance_buffer_slots).
  maintenanceBufferSlots?: number;
}): Slot[] {
  const { now, connectorStatus, connectorId } = opts;
  const bufferSlots = Math.max(0, opts.maintenanceBufferSlots ?? 1);
  const SLOT_MS = 60 * 60 * 1000;
  const startOfDay = new Date(now);
  startOfDay.setHours(0, 0, 0, 0);

  const relevantBookings = opts.bookings
    .filter((b) => ["reserved", "active"].includes(b.status))
    .filter((b) => connectorId == null || b.connectorId == null || b.connectorId === connectorId)
    .map((b) => ({
      ...b,
      startAt: new Date(b.startAt),
      endAt: new Date(b.endAt),
    }));

  const relevantBlocks = (opts.blocks ?? [])
    .filter((b) => connectorId == null || b.connectorId === connectorId)
    .map((b) => ({
      ...b,
      startAt: new Date(b.startAt),
      endAt: new Date(b.endAt),
    }));

  const chargerIsInUseNow = connectorStatus
    ? IN_USE_STATUSES.includes(connectorStatus)
    : false;

  const slots: Slot[] = [];
  for (let h = SLOT_START_HOUR; h < SLOT_END_HOUR; h++) {
    const slotStart = new Date(startOfDay);
    slotStart.setHours(h, 0, 0, 0);
    const slotEnd = new Date(startOfDay);
    slotEnd.setHours(h + 1, 0, 0, 0);

    const booking = relevantBookings.find(
      (b) => b.startAt.getTime() === slotStart.getTime()
    );
    const block = relevantBlocks.find(
      (b) => b.startAt < slotEnd && b.endAt > slotStart
    );
    // Buffer: this slot starts within N slots after a maintenance block ends.
    const bufferBlock =
      bufferSlots > 0
        ? relevantBlocks.find(
            (b) =>
              slotStart.getTime() >= b.endAt.getTime() &&
              slotStart.getTime() < b.endAt.getTime() + bufferSlots * SLOT_MS
          )
        : undefined;

    const slotIsNow = now >= slotStart && now < slotEnd;

    let state: SlotState;
    let bookedBy: string | undefined;
    let blockReason: string | undefined;

    if (booking) {
      const isLive = now >= booking.startAt && now < booking.endAt;
      state = isLive ? "live" : "booked";
      bookedBy = booking.user?.name;
    } else if (block) {
      state = "blocked";
      blockReason = block.reason;
    } else if (bufferBlock && slotEnd > now) {
      state = "suspended";
      blockReason = "Buffer after maintenance (in case it overruns)";
    } else if (slotIsNow && chargerIsInUseNow) {
      state = "live";
    } else if (slotEnd <= now) {
      state = "past";
    } else {
      state = "available";
    }

    // Any slot whose time has fully elapsed is past, regardless of booking status.
    if (state !== "live" && slotEnd <= now) {
      state = "past";
    }

    slots.push({ hour: h, startAt: slotStart, endAt: slotEnd, state, bookedBy, blockReason });
  }

  return slots;
}

export function todayBookingsWhereClause(now: Date) {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  return { startAt: { gte: start, lt: end } };
}