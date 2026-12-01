import { join, resolve } from 'node:path';
import { startPmsServer } from './http/pms_server.ts';

const port = Number(process.env.PORT ?? '3000');
const host = process.env.HOST ?? '127.0.0.1';
const defaultDb = join(resolve(import.meta.dirname, '..'), 'staygrid.db');
const dbPath = process.env.STAYGRID_DB_PATH ?? defaultDb;
const businessDate = process.env.STAYGRID_BUSINESS_DATE ?? '2026-12-10';

const runtime = await startPmsServer({
  port: Number.isFinite(port) ? port : 3000,
  host,
  dbPath,
  businessDate,
  seedDemo: true,
});

console.log(`StayGrid PMS & Channel Manager running at ${runtime.url}`);
console.log(`Business Date: ${runtime.context.businessDate} | DB: ${dbPath}`);

async function shutdown(signal: string): Promise<void> {
  console.log(`\nReceived ${signal}, shutting down StayGrid PMS...`);
  await runtime.close();
  process.exit(0);
}

process.on('SIGINT', () => {
  void shutdown('SIGINT');
});
process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});
