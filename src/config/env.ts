// Settings read from the environment (.env locally, the host's settings in production).
// Optional services (WhatsApp, email, photo uploads, Google sign-in) switch on when their keys are set.
import 'dotenv/config';
import { z } from 'zod';

const optional = z.string().optional().transform((v) => (v ? v : undefined));

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().default(4000),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  JWT_SECRET: z.string().min(24, 'JWT_SECRET must be at least 24 characters'),
  /** Website addresses allowed to call the API, comma separated. */
  CORS_ORIGINS: z.string().default('http://localhost:5173,http://localhost:4173'),
  /** The public website, used in links inside WhatsApp messages and emails. */
  SITE_URL: z.string().url().default('http://localhost:5173'),

  // Admin sign-in: Google accounts in ADMIN_EMAILS, and/or a password.
  ADMIN_EMAILS: z.string().default(''),
  GOOGLE_CLIENT_ID: optional,
  ADMIN_PASSWORD: optional,

  // WhatsApp Cloud API (Meta). With a template name, every message uses that template.
  WHATSAPP_TOKEN: optional,
  WHATSAPP_PHONE_NUMBER_ID: optional,
  WHATSAPP_TEMPLATE: optional,
  WHATSAPP_TEMPLATE_LANG: z.string().default('en'),

  // Email through Brevo.
  BREVO_API_KEY: optional,
  EMAIL_FROM: optional,
  EMAIL_FROM_NAME: z.string().default('Sutar Solutions'),

  // Photo uploads through Cloudinary.
  CLOUDINARY_CLOUD_NAME: optional,
  CLOUDINARY_API_KEY: optional,
  CLOUDINARY_API_SECRET: optional,
  CLOUDINARY_FOLDER: z.string().default('sutar-solutions'),

  /** Protects the scheduled daily summary (Vercel sends it as a Bearer token). */
  CRON_SECRET: optional,
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  const problems = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
  throw new Error(`Invalid environment settings:\n${problems}\nCopy .env.example to .env and fill it in.`);
}

export const env = parsed.data;

export const features = {
  whatsapp: !!(env.WHATSAPP_TOKEN && env.WHATSAPP_PHONE_NUMBER_ID),
  email: !!(env.BREVO_API_KEY && env.EMAIL_FROM),
  uploads: !!(env.CLOUDINARY_CLOUD_NAME && env.CLOUDINARY_API_KEY && env.CLOUDINARY_API_SECRET),
  google: !!env.GOOGLE_CLIENT_ID,
  password: !!env.ADMIN_PASSWORD,
};

export const adminEmails = env.ADMIN_EMAILS.split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
export const corsOrigins = env.CORS_ORIGINS.split(',').map((o) => o.trim().replace(/\/$/, '')).filter(Boolean);
