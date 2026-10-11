import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";

const db = new PrismaClient();

// Demo population is isolated by this email domain so it can be wiped/re-run
// cleanly without touching real users or the separate seed-analytics data.
const DOMAIN = "@evolve.seed";

const FIRST = ["Alice","Bob","Carol","Dan","Eve","Frank","Grace","Henry","Iris","Jack","Kira","Liam","Mia","Noah","Olivia","Paul","Quinn","Riya","Sam","Tara","Uma","Victor","Wendy","Xavier","Yara","Zane","Anaya","Brian","Clara","David","Ella","Felix","Gina","Hugo","Ines","Jamal","Kavi","Lila","Mark","Nadia"];
const LAST = ["Dubois","Ramphul","Lim","Naidoo","Patel","Chen","Singh","Reddy","Khan","Ali","Joubert","Bissoon","Hossen","Sookhun","Beejan","Mahadeo","Pillay","Bhugun","Ramdass","Veerasamy"];
const DEPARTMENTS = ["Technology", "Strategy", "Operations", "Workplace", "Finance", "Marketing", "HR", "Legal"];
const JOB_BY_DEPT: Record<string, string[]> = {
  Technology: ["Software Engineer", "Senior Engineer", "Tech Lead", "Cloud Architect", "Data Engineer"],
  Strategy: ["Consultant", "Senior Consultant", "Manager", "Managing Director"],
  Operations: ["Consultant", "Operations Lead", "Manager"],
  Workplace: ["Workplace Specialist", "Workplace Manager"],
  Finance: ["Analyst", "Finance Manager", "Controller"],
  Marketing: ["Marketing Manager", "Brand Specialist"],
  HR: ["HR Business Partner", "Recruiter"],
  Legal: ["Legal Counsel", "Compliance Officer"],
};
const FLEET = [
  { make: "Tesla", models: ["Model 3", "Model Y", "Model S"] },
  { make: "BMW", models: ["i4", "iX3", "i5"] },
  { make: "Polestar", models: ["2", "3"] },
  { make: "Hyundai", models: ["Ioniq 5", "Ioniq 6", "Kona Electric"] },
  { make: "Kia", models: ["EV6", "Niro EV"] },
  { make: "Volkswagen", models: ["ID.3", "ID.4"] },
  { make: "Mercedes-Benz", models: ["EQA", "EQB"] },
  { make: "Audi", models: ["Q4 e-tron", "e-tron"] },
  { make: "MG", models: ["MG4", "ZS EV"] },
  { make: "Nissan", models: ["Leaf", "Ariya"] },
  { make: "Renault", models: ["Zoe", "Megane E-Tech"] },
];
// Only the two real CSMS charge points (so booking and analytics stay consistent).
// Weighted so CP-NEX-001 is busiest → still surfaces a utilization imbalance.
const STATIONS: { identity: string; weight: number }[] = [
  { identity: "CP-NEX-001", weight: 3 },
  { identity: "CP-NEX-002", weight: 2 },
];
const MAINT_REASONS = ["Firmware update", "Cable fault repair", "RCD replacement", "Scheduled inspection", "Connector cleaning", "Ground fault check"];

const pick = <T,>(a: T[]): T => a[Math.floor(Math.random() * a.length)];
const randInt = (min: number, max: number) => Math.floor(Math.random() * (max - min + 1)) + min;
function gauss(mean: number, sd: number) {
  const u = 1 - Math.random(), v = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v) * sd + mean;
}
function weightedStation(): string {
  const total = STATIONS.reduce((a, s) => a + s.weight, 0);
  let r = Math.random() * total;
  for (const s of STATIONS) { if ((r -= s.weight) <= 0) return s.identity; }
  return STATIONS[0].identity;
}
function peakHour(): number {
  const roll = Math.random();
  return roll < 0.4 ? randInt(8, 10) : roll < 0.6 ? randInt(12, 13) : roll < 0.9 ? randInt(14, 18) : randInt(19, 21);
}

const NOW = new Date();
const SINCE = new Date(NOW.getTime() - 90 * 24 * 60 * 60 * 1000);
const USER_COUNT = 30;

async function main() {
  console.log("Cleaning previous demo data…");
  const existing = await db.user.findMany({ where: { email: { endsWith: DOMAIN } }, select: { id: true } });
  const oldIds = existing.map((u) => u.id);
  if (oldIds.length) {
    await db.booking.deleteMany({ where: { userId: { in: oldIds } } }); // cascades their transfers
    await db.transferRequest.deleteMany({ where: { OR: [{ fromUserId: { in: oldIds } }, { toUserId: { in: oldIds } }] } });
    await db.chargingSession.deleteMany({ where: { userId: { in: oldIds } } });
    await db.maintenanceBlock.deleteMany({ where: { createdByUserId: { in: oldIds } } });
    await db.user.deleteMany({ where: { id: { in: oldIds } } }); // cascades scoreEvents + notifications
  }

  console.log(`Creating ${USER_COUNT} demo users…`);
  const passwordHash = await bcrypt.hash("evolve123", 10);
  const users = [];
  for (let i = 0; i < USER_COUNT; i++) {
    const name = `${pick(FIRST)} ${pick(LAST)}`;
    const n = 500 + i;
    const dept = pick(DEPARTMENTS);
    const years = Math.max(0, Math.round(gauss(5, 4)));
    const joinedAt = new Date();
    joinedAt.setFullYear(joinedAt.getFullYear() - years, randInt(0, 11), randInt(1, 28));
    const car = pick(FLEET);
    // Score distribution: ~30% good, ~50% fair, ~20% low
    const roll = Math.random();
    const score = roll < 0.3 ? randInt(86, 98) : roll < 0.8 ? randInt(62, 84) : randInt(35, 58);
    const u = await db.user.create({
      data: {
        email: `demo${n}${DOMAIN}`,
        passwordHash,
        name,
        rfidTag: `RFID-SEED-${n}`,
        role: "user",
        department: dept,
        jobTitle: pick(JOB_BY_DEPT[dept]),
        employeeId: `SEED-${n}`,
        joinedAt,
        privacyAckAt: new Date(),
        carMake: car.make,
        carModel: pick(car.models),
        carYear: randInt(2019, 2024),
        carPlate: `MU ${randInt(1000, 9999)} ${String.fromCharCode(65 + randInt(0, 25))}${String.fromCharCode(65 + randInt(0, 25))}`,
        score,
      },
    });
    users.push(u);
  }

  console.log("Generating charging sessions (90 days, growth trend, peak hours)…");
  const sessionData: any[] = [];
  const totalDays = 90;
  for (const user of users) {
    const profile = Math.random();
    const perWeek = profile < 0.2 ? gauss(4, 1) : profile < 0.75 ? gauss(2, 0.8) : gauss(0.6, 0.4);
    for (let d = 0; d < totalDays; d++) {
      const day = new Date(SINCE.getTime() + d * 24 * 60 * 60 * 1000);
      const dow = day.getDay();
      const isWeekday = dow >= 1 && dow <= 5;
      const growth = 0.6 + 0.8 * (d / totalDays); // recent half busier than older half
      const chance = (perWeek / 5) * (isWeekday ? 1 : 0.25) * growth;
      if (Math.random() >= chance) continue;

      const startTime = new Date(day);
      startTime.setHours(peakHour(), randInt(0, 59), 0, 0);
      const durationMin = Math.max(15, Math.min(120, Math.round(gauss(52, 22))));
      const stopTime = new Date(startTime.getTime() + durationMin * 60 * 1000);
      const powerKw = 7.4 * (["Tesla", "BMW", "Polestar", "Audi"].includes(user.carMake ?? "") ? 1 : 0.9);
      const energyWh = Math.round(((powerKw * durationMin) / 60) * 1000 * (0.9 + Math.random() * 0.2));
      sessionData.push({
        csmsSessionId: null,
        userId: user.id,
        stationIdentity: weightedStation(),
        connectorId: 1,
        startTime,
        stopTime,
        energyWh,
        durationSec: durationMin * 60,
        userNameSnap: user.name,
        userEmailSnap: user.email,
        departmentSnap: user.department,
        jobTitleSnap: user.jobTitle,
        employeeIdSnap: user.employeeId,
        carMakeSnap: user.carMake,
        carModelSnap: user.carModel,
        carYearSnap: user.carYear,
        source: "seed",
      });
    }
  }
  // Insert in chunks
  for (let i = 0; i < sessionData.length; i += 500) {
    await db.chargingSession.createMany({ data: sessionData.slice(i, i + 500) });
  }

  console.log("Generating bookings (varied statuses)…");
  const bookingData: any[] = [];
  const BOOKINGS = 220;
  for (let i = 0; i < BOOKINGS; i++) {
    const user = pick(users);
    const roll = Math.random();
    let status: string;
    let start: Date;
    if (roll < 0.05) {
      // upcoming reserved
      status = "reserved";
      start = new Date(NOW.getTime() + randInt(1, 3) * 24 * 60 * 60 * 1000);
      start.setHours(peakHour(), 0, 0, 0);
    } else {
      status = roll < 0.6 ? "completed" : roll < 0.75 ? "cancelled" : roll < 0.87 ? "no_show" : "rejected";
      const dayOffset = randInt(0, 89);
      start = new Date(SINCE.getTime() + dayOffset * 24 * 60 * 60 * 1000);
      start.setHours(peakHour(), 0, 0, 0);
    }
    const end = new Date(start.getTime() + 60 * 60 * 1000);
    bookingData.push({
      userId: user.id,
      stationIdentity: weightedStation(),
      connectorId: 1,
      startAt: start,
      endAt: end,
      status,
      createdAt: new Date(start.getTime() - randInt(1, 48) * 60 * 60 * 1000),
    });
  }
  await db.booking.createMany({ data: bookingData });

  console.log("Generating maintenance blocks (downtime)…");
  const creator = users[0];
  for (let i = 0; i < 8; i++) {
    const start = new Date(SINCE.getTime() + randInt(0, 85) * 24 * 60 * 60 * 1000);
    start.setHours(randInt(6, 18), 0, 0, 0);
    const end = new Date(start.getTime() + randInt(1, 4) * 60 * 60 * 1000);
    await db.maintenanceBlock.create({
      data: {
        stationIdentity: weightedStation(),
        connectorId: 1,
        startAt: start,
        endAt: end,
        reason: pick(MAINT_REASONS),
        createdByUserId: creator.id,
        csmsBlocked: false,
        active: end > NOW, // past ones inactive
      },
    });
  }

  console.log("Generating accepted transfers…");
  const demoBookings = await db.booking.findMany({
    where: { userId: { in: users.map((u) => u.id) } },
    select: { id: true, userId: true, createdAt: true },
    take: 60,
  });
  for (let i = 0; i < Math.min(15, demoBookings.length); i++) {
    const b = demoBookings[i];
    const to = pick(users.filter((u) => u.id !== b.userId));
    await db.transferRequest.create({
      data: {
        bookingId: b.id,
        fromUserId: b.userId,
        toUserId: to.id,
        status: "accepted",
        createdAt: b.createdAt,
        resolvedAt: new Date(b.createdAt.getTime() + randInt(5, 120) * 60 * 1000),
      },
    });
  }

  console.log("Generating score-event history…");
  for (const u of users) {
    const events = randInt(0, 4);
    for (let k = 0; k < events; k++) {
      const good = Math.random() < 0.7;
      await db.scoreEvent.create({
        data: {
          userId: u.id,
          type: good ? "completed_charge" : "no_show",
          delta: good ? 4 : -15,
          reason: good ? "Completed a charge" : "No-show: reserved slot unused",
          ref: `demo:${u.id}:${k}`,
          createdAt: new Date(SINCE.getTime() + randInt(0, 89) * 24 * 60 * 60 * 1000),
        },
      });
    }
  }

  const counts = {
    users: users.length,
    sessions: sessionData.length,
    bookings: bookingData.length,
  };
  console.log(`\nDemo data complete: ${counts.users} users, ${counts.sessions} sessions, ${counts.bookings} bookings, 8 maintenance blocks, ~15 transfers.`);
}

main()
  .catch((e) => { console.error(e); process.exit(1); })
  .finally(() => db.$disconnect());
