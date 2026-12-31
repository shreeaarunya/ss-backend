// Settings read from the environment (.env locally, the host's variables in production).
// WhatsApp, email and photo uploads each switch on when their keys are set.
import 'dotenv/config';
import { z } from 'zod';

// Goa time everywhere: reference numbers, "today" and the morning summary must not follow the server's clock.
process.env.TZ ||= 'Asia/Kolkata';

const optional = z.string().optional().transform((v) => v?.trim() || undefined);

const schema = z.object({
  // The compiled server (dist/*.js) is production unless told otherwise.
  NODE_ENV: z.enum(['development', 'test', 'production']).default(__filename.endsWith('.js') ? 'production' : 'development'),
  PORT: z.coerce.number().default(4000),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  JWT_SECRET: z.string().min(24, 'JWT_SECRET must be at least 24 characters'),
  /** Website addresses allowed to call the API, comma separated. */
  CORS_ORIGINS: z.string().default('http://localhost:5173,http://localhost:4173'),
  /** The public website, used in links inside WhatsApp messages and emails. */
  SITE_URL: z.string().url().default('http://localhost:5173'),
  /** The password for the admin panel. */
  ADMIN_PASSWORD: optional,

  // WhatsApp Cloud API (Meta).
  WHATSAPP_TOKEN: optional,
  WHATSAPP_PHONE_NUMBER_ID: optional,
  WHATSAPP_ACCOUNT_ID: optional,
  /** Only for delivery ticks and customers' replies: proves that a report really comes from Meta. */
  WHATSAPP_APP_SECRET: optional,
  WHATSAPP_TEMPLATE_LANG: z.string().default('en'),
  WHATSAPP_API_VERSION: z.string().regex(/^v\d+\.\d+$/).default('v27.0'),

  // Email through Brevo.
  BREVO_API_KEY: optional,
  EMAIL_FROM: optional,
  EMAIL_FROM_NAME: z.string().default('Sutar Solutions'),

  // Photo uploads through Cloudinary.
  CLOUDINARY_CLOUD_NAME: optional,
  CLOUDINARY_API_KEY: optional,
  CLOUDINARY_API_SECRET: optional,
  CLOUDINARY_FOLDER: z.string().default('sutar-solutions'),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  const problems = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
  throw new Error(`Invalid environment settings:\n${problems}\nCopy .env.example to .env and fill it in.`);
}

export const env = parsed.data;

const missing = (...keys: (keyof typeof env)[]) => keys.filter((k) => !env[k]) as string[];

/** The keys each service still needs. Empty: its keys are all set. */
export const missingKeys = {
  whatsapp: missing('WHATSAPP_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID', 'WHATSAPP_ACCOUNT_ID'),
  email: missing('BREVO_API_KEY', 'EMAIL_FROM'),
  uploads: missing('CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET'),
};

export const corsOrigins = env.CORS_ORIGINS.split(',').map((o) => o.trim().replace(/\/$/, '')).filter(Boolean);
