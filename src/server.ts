// Starts the API on a port (local development, or a host that runs Node, like Render or Railway).
import { env } from './config/env';
import { logger } from './lib/core';
import { createApp } from './app';

createApp().listen(env.PORT, () => logger.info(`Sutar Solutions API on http://localhost:${env.PORT}`));
