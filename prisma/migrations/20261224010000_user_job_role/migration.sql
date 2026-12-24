CREATE TYPE "JobRole" AS ENUM ('unassigned', 'warehouse', 'office');
ALTER TABLE "User" ADD COLUMN "jobRole" "JobRole" NOT NULL DEFAULT 'unassigned';
