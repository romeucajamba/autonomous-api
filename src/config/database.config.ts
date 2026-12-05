import { registerAs } from '@nestjs/config';
import { env } from './env.config.js';

export default registerAs('database', () => ({
  url: env.DATABASE_URL,
  runMigrations: env.RUN_MIGRATIONS,
}));
