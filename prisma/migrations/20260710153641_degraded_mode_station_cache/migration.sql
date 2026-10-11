-- AlterTable
ALTER TABLE "Booking" ADD COLUMN     "authPending" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "StationSnapshot" (
    "identity" TEXT NOT NULL,
    "location" TEXT,
    "vendor" TEXT,
    "model" TEXT,
    "connected" BOOLEAN NOT NULL DEFAULT false,
    "connectors" JSONB NOT NULL DEFAULT '[]',
    "fetchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StationSnapshot_pkey" PRIMARY KEY ("identity")
);
