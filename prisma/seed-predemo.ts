import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
const db = new PrismaClient();

async function main() {
  const passwordHash = await bcrypt.hash("evolve123", 10);

  const accounts = [
    {
      email: "beelallpredemo@accenture.com",
      name: "Beelall",
      rfidTag: "RFID-PRE-ADM1",
      role: "admin" as const,
      department: "Workplace",
      jobTitle: "Workplace Manager",
      employeeId: "ADM-0002",
      score: 88,
    },
    {
      email: "naajidahpredemo@accenture.com",
      name: "Naajidah",
      rfidTag: "RFID-PRE-001",
      role: "user" as const,
      department: "Technology",
      jobTitle: "Software Engineer",
      employeeId: "EMP-0005",
      score: 92,
    },
    {
      email: "desiganpredemo@accenture.com",
      name: "Desigan",
      rfidTag: "RFID-PRE-002",
      role: "user" as const,
      department: "Technology",
      jobTitle: "Consultant",
      employeeId: "EMP-0006",
      score: 78,
    },
    {
      email: "deeveshpredemo@accenture.com",
      name: "Deevesh",
      rfidTag: "RFID-PRE-003",
      role: "user" as const,
      department: "Strategy",
      jobTitle: "Analyst",
      employeeId: "EMP-0007",
      score: 85,
    },
    // RHR accounts
    {
      email: "beelallrhr@accenture.com",
      name: "Beelall",
      rfidTag: "RFID-RHR-ADM1",
      role: "admin" as const,
      department: "Workplace",
      jobTitle: "Workplace Manager",
      employeeId: "RHR-ADM-001",
      score: 88,
    },
    {
      email: "desiganrhr@accenture.com",
      name: "Desigan",
      rfidTag: "RFID-RHR-001",
      role: "user" as const,
      department: "Technology",
      jobTitle: "Consultant",
      employeeId: "RHR-EMP-001",
      score: 78,
    },
    {
      email: "naajidahrhr@accenture.com",
      name: "Naajidah",
      rfidTag: "RFID-RHR-002",
      role: "user" as const,
      department: "Technology",
      jobTitle: "Software Engineer",
      employeeId: "RHR-EMP-002",
      score: 92,
    },
    {
      email: "deeveshrhr@accenture.com",
      name: "Deevesh",
      rfidTag: "RFID-RHR-003",
      role: "user" as const,
      department: "Strategy",
      jobTitle: "Analyst",
      employeeId: "RHR-EMP-003",
      score: 85,
    },
    {
      email: "shanerhr@accenture.com",
      name: "Shane",
      rfidTag: "RFID-RHR-004",
      role: "user" as const,
      department: "Operations",
      jobTitle: "Consultant",
      employeeId: "RHR-EMP-004",
      score: 80,
    },
  ];

  for (const account of accounts) {
    await db.user.upsert({
      where: { email: account.email },
      update: { passwordHash, role: account.role },
      create: {
        ...account,
        passwordHash,
        joinedAt: new Date("2024-01-15"),
        privacyAckAt: new Date(),
        carMake: null,
        carModel: null,
        carYear: null,
        carPlate: null,
      },
    });
    console.log(`  ✓ ${account.email} (${account.role})`);
  }

  console.log("Pre-demo seed done.");
}

main().finally(() => db.$disconnect());
