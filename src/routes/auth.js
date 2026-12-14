import { Router } from 'express';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { z } from 'zod';
import { User } from '../models/index.js';
import { validate } from '../middleware/validate.js';
import { requireAuth, optionalAuth, setAuthCookie, clearAuthCookie } from '../middleware/auth.js';
import { authLimiter } from '../middleware/rateLimit.js';
import { ah, badRequest, conflict, unauthorized } from '../lib/errors.js';
import { userSummary } from '../services/rewards.js';
import { sendMail } from '../lib/mailer.js';
import { env } from '../config/env.js';

const r = Router();
let DUMMY_HASH = null;

const password = z
  .string()
  .min(8, 'Parol kamida 8 belgidan iborat bo\'lsin')
  .max(100)
  .regex(/[A-Za-z]/, 'Parolda kamida bitta harf bo\'lsin')
  .regex(/\d/, 'Parolda kamida bitta raqam bo\'lsin');

const registerSchema = z.object({
  username: z.string().trim().toLowerCase().min(3, 'Login kamida 3 belgi').max(24).regex(/^[a-z0-9_]+$/, 'Login faqat lotin harflari, raqam va _ dan iborat bo\'lsin'),
  displayName: z.string().trim().min(2, 'Ism kamida 2 belgi').max(50),
  email: z.string().trim().toLowerCase().email('Email noto\'g\'ri'),
  password,
  lang: z.enum(['uz', 'ru', 'en']).optional(),
});

r.post(
  '/register',
  authLimiter,
  validate({ body: registerSchema }),
  ah(async (req, res) => {
    const { username, displayName, email, password: pw, lang } = req.valid.body;
    const exists = await User.findOne({ $or: [{ email }, { username }] }).select('email username');
    if (exists) throw conflict(exists.email === email ? 'EMAIL_TAKEN' : 'USERNAME_TAKEN', exists.email === email ? 'Bu email band' : 'Bu login band');
    const user = await User.create({ username, displayName, email, passwordHash: await bcrypt.hash(pw, 12), settings: { lang: lang ?? 'uz', theme: 'dark' } });
    setAuthCookie(res, user);
    res.status(201).json({ user: userSummary(user) });
  })
);

r.post(
  '/login',
  authLimiter,
  validate({ body: z.object({ login: z.string().trim().toLowerCase().min(3).max(100), password: z.string().min(1).max(100) }) }),
  ah(async (req, res) => {
    const { login, password: pw } = req.valid.body;
    const user = await User.findOne(login.includes('@') ? { email: login } : { username: login }).select('+passwordHash');
    // Vaqt bo'yicha farqni kamaytirish uchun foydalanuvchi bo'lmasa ham hash solishtiramiz
    const ok = await bcrypt.compare(pw, user?.passwordHash ?? (DUMMY_HASH ??= await bcrypt.hash('codeverse-dummy', 12)));
    if (!user || !ok) throw unauthorized('Login yoki parol noto\'g\'ri');
    if (user.isBanned) throw badRequest('BANNED', 'Akkaunt bloklangan');
    user.lastLoginAt = new Date();
    await user.save();
    setAuthCookie(res, user);
    res.json({ user: userSummary(user) });
  })
);

r.post('/logout', (_req, res) => {
  clearAuthCookie(res);
  res.json({ ok: true });
});

r.get(
  '/me',
  optionalAuth,
  ah(async (req, res) => {
    res.json({ user: req.user ? userSummary(req.user) : null });
  })
);

const hashToken = (t) => crypto.createHash('sha256').update(t).digest('hex');

r.post(
  '/forgot-password',
  authLimiter,
  validate({ body: z.object({ email: z.string().trim().toLowerCase().email() }) }),
  ah(async (req, res) => {
    const user = await User.findOne({ email: req.valid.body.email });
    if (user) {
      const token = crypto.randomBytes(32).toString('hex');
      user.resetTokenHash = hashToken(token);
      user.resetTokenExpires = new Date(Date.now() + 60 * 60 * 1000);
      await user.save();
      const link = `${env.CLIENT_URL}/reset-password?token=${token}`;
      await sendMail({
        to: user.email,
        subject: 'CODEVERSE — parolni tiklash',
        text: `Salom, ${user.displayName}! Parolni tiklash uchun havola (1 soat amal qiladi): ${link}`,
        html: `<p>Salom, ${user.displayName.replace(/[<>&]/g, '')}!</p><p>Parolni tiklash uchun havola (1 soat amal qiladi):</p><p><a href="${link}">${link}</a></p>`,
      });
    }
    // Email mavjudligini oshkor qilmaslik uchun javob har doim bir xil
    res.json({ ok: true });
  })
);

r.post(
  '/reset-password',
  authLimiter,
  validate({ body: z.object({ token: z.string().length(64), password }) }),
  ah(async (req, res) => {
    const user = await User.findOne({ resetTokenHash: hashToken(req.valid.body.token), resetTokenExpires: { $gt: new Date() } }).select('+resetTokenHash +resetTokenExpires');
    if (!user) throw badRequest('TOKEN_INVALID', 'Havola yaroqsiz yoki muddati o\'tgan');
    user.passwordHash = await bcrypt.hash(req.valid.body.password, 12);
    user.resetTokenHash = undefined;
    user.resetTokenExpires = undefined;
    user.tokenVersion = (user.tokenVersion ?? 0) + 1; // boshqa qurilmalardagi sessiyalar yopiladi
    await user.save();
    setAuthCookie(res, user);
    res.json({ user: userSummary(user) });
  })
);

r.post(
  '/change-password',
  requireAuth,
  validate({ body: z.object({ current: z.string().min(1), next: password }) }),
  ah(async (req, res) => {
    const user = await User.findById(req.user._id).select('+passwordHash');
    if (!(await bcrypt.compare(req.valid.body.current, user.passwordHash))) throw badRequest('WRONG_PASSWORD', 'Joriy parol noto\'g\'ri');
    user.passwordHash = await bcrypt.hash(req.valid.body.next, 12);
    user.tokenVersion = (user.tokenVersion ?? 0) + 1;
    await user.save();
    setAuthCookie(res, user);
    res.json({ ok: true });
  })
);

export default r;
