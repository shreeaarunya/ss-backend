// Starts the API, and what runs beside it: unfinished messages, the morning summary and the
// regular check on WhatsApp.
import { env } from './config/env';
import { logger, prisma } from './lib/core';
import { whatsappStatus } from './lib/whatsapp';
import { planDailySummary, sendUnfinished } from './services/alerts';
import { createApp } from './app';

const server = createApp().listen(env.PORT, () => logger.info(`Sutar Solutions API on port ${env.PORT}`));
const failed = (what: string) => (err: unknown) => logger.error({ err }, what);

// Meta approves messages in its own time, so look again every quarter of an hour.
void whatsappStatus();
setInterval(() => void whatsappStatus(), 15 * 60_000).unref();

if (env.NODE_ENV === 'production') {
  if (!env.ADMIN_PASSWORD) logger.warn('ADMIN_PASSWORD is not set, so nobody can sign in to the admin panel');
  sendUnfinished().catch(failed('Unfinished messages could not be sent'));
  planDailySummary().catch(failed('The daily summary could not be planned'));
}

process.on('unhandledRejection', failed('Unhandled error'));

/** The host stops the old version on every deploy: finish what is running, then close. */
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    server.close(() => void prisma.$disconnect().finally(() => process.exit(0)));
    setTimeout(() => process.exit(0), 10_000).unref();
  });
}
