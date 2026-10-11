import { db } from "@/lib/db";

export const DEFAULT_TARIFF_DAY = 5.5;
export const DEFAULT_TARIFF_EVENING = 8.5;
export const DEFAULT_CO2_FACTOR = 0.15;
const EVENING_HOUR = 18; // 18:00 = 6pm

export async function getTariffs(): Promise<{ day: number; evening: number; co2Factor: number }> {
  const rules = await db.bookingRule.findMany({
    where: { key: { in: ["tariff_day_per_kwh", "tariff_evening_per_kwh", "co2_factor_per_kwh"] } },
  });
  const map = Object.fromEntries(rules.map((r) => [r.key, parseFloat(r.value)]));
  return {
    day: map["tariff_day_per_kwh"] ?? DEFAULT_TARIFF_DAY,
    evening: map["tariff_evening_per_kwh"] ?? DEFAULT_TARIFF_EVENING,
    co2Factor: map["co2_factor_per_kwh"] ?? DEFAULT_CO2_FACTOR,
  };
}

export function sessionCostMur(
  energyWh: number,
  startTime: Date | string,
  tariffs: { day: number; evening: number }
): number {
  const hour = new Date(startTime).getHours();
  const rate = hour >= EVENING_HOUR ? tariffs.evening : tariffs.day;
  return (energyWh / 1000) * rate;
}
