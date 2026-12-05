import { registerAs } from '@nestjs/config';
import { env } from './env.config.js';

export default registerAs('jwt', () => ({
  secret: env.JWT_SECRET,
  accessExpiration: env.JWT_ACCESS_EXPIRATION,
  refreshExpiration: env.JWT_REFRESH_EXPIRATION,
}));
