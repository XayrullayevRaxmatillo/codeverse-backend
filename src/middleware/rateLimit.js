import rateLimit from 'express-rate-limit';

const json = (message) => ({ error: { code: 'RATE_LIMIT', message } });

export const apiLimiter = rateLimit({ windowMs: 60_000, limit: 300, standardHeaders: 'draft-7', legacyHeaders: false, message: json('Juda ko\'p so\'rov. Birozdan keyin urinib ko\'ring.') });
export const authLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false, message: json('Juda ko\'p urinish. 15 daqiqadan keyin qayta urinib ko\'ring.') });
export const aiLimiter = rateLimit({
  windowMs: 60 * 60_000,
  limit: 30,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) => `u:${req.user?._id ?? 'anon'}`, // requireAuth'dan keyin ishlatiladi
  message: json('AI mentor limiti tugadi (soatiga 30 ta so\'rov). Keyinroq urinib ko\'ring.'),
});
