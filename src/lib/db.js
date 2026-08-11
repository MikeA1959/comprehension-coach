import { PrismaClient } from '@prisma/client';

// Standard Next.js dev-mode singleton pattern - without this, hot reload
// would spin up a brand new PrismaClient (and DB connection) on every file
// change, quickly exhausting connections.
const globalForPrisma = globalThis;

export const prisma = globalForPrisma.prisma || new PrismaClient();

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.prisma = prisma;
}
