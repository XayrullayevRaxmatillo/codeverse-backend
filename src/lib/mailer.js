import nodemailer from 'nodemailer';
import { env, isProd } from '../config/env.js';

let transporter = null;
if (env.SMTP_HOST) {
  transporter = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_PORT === 465,
    auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
  });
}

export const mailEnabled = () => !!transporter;

export async function sendMail({ to, subject, text, html }) {
  if (!transporter) {
    if (!isProd) console.log(`\n📧 [DEV] Email (SMTP sozlanmagan)\n   To: ${to}\n   Subject: ${subject}\n   ${text}\n`);
    return false;
  }
  await transporter.sendMail({ from: env.MAIL_FROM, to, subject, text, html });
  return true;
}
