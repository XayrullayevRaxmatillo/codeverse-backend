import 'dotenv/config';
import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().positive().default(5000),
  CLIENT_URL: z.string().url().default('http://localhost:5173'),
  MONGODB_URI: z.string().min(1).default('mongodb://127.0.0.1:27017/codeverse'),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET kamida 32 belgi bo\'lishi kerak'),
  JWT_EXPIRES_IN: z.string().default('7d'),
  COOKIE_SAMESITE: z.enum(['lax', 'strict', 'none']).default('lax'),
  AI_PROVIDER: z.enum(['', 'anthropic', 'openai']).default(''),
  ANTHROPIC_API_KEY: z.string().default(''),
  ANTHROPIC_MODEL: z.string().default('claude-sonnet-5-5'),
  OPENAI_API_KEY: z.string().default(''),
  OPENAI_MODEL: z.string().default('gpt-4.1-mini'),
  SMTP_HOST: z.string().default(''),
  SMTP_PORT: z.coerce.number().default(587),
  SMTP_USER: z.string().default(''),
  SMTP_PASS: z.string().default(''),
  MAIL_FROM: z.string().default('CODEVERSE <no-reply@codeverse.local>'),
  SERVE_CLIENT: z
    .string()
    .default('false')
    .transform((v) => v === 'true'),
  SEED_DEMO: z
    .string()
    .default('true')
    .transform((v) => v === 'true'),
  DEMO_EMAIL: z.string().email().default('demo@codeverse.dev'),
  DEMO_PASSWORD: z.string().min(8).default('Demo12345!'),
  ADMIN_EMAIL: z.string().email().default('admin@codeverse.dev'),
  ADMIN_PASSWORD: z.string().min(8).default('Admin12345!'),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error('❌ .env sozlamalarida xato:');
  for (const issue of parsed.error.issues) console.error(`  - ${issue.path.join('.')}: ${issue.message}`);
  console.error('server/.env.example faylidan nusxa olib, server/.env yarating.');
  process.exit(1);
}

export const env = parsed.data;
export const isProd = env.NODE_ENV === 'production';
