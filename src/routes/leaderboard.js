import { Router } from 'express';
import { z } from 'zod';
import { User, XpEvent } from '../models/index.js';
import { optionalAuth } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { ah } from '../lib/errors.js';
import { dayKey, levelForXp } from '../lib/gamification.js';
import { sid } from '../services/serialize.js';

const r = Router();

function periodStart(period) {
  const now = new Date();
  if (period === 'daily') return dayKey(now);
  if (period === 'weekly') return dayKey(new Date(now.getTime() - 6 * 86_400_000));
  if (period === 'monthly') return dayKey(new Date(now.getTime() - 29 * 86_400_000));
  return null;
}

// Faqat ommaviy ma'lumotlar: login, ism, avatar, daraja, XP (email va boshqalar yo'q)
const pub = (u, xp) => ({ id: sid(u), username: u.username, displayName: u.displayName, equipped: u.equipped, level: levelForXp(u.xp), xp });

r.get(
  '/',
  optionalAuth,
  validate({ query: z.object({ period: z.enum(['daily', 'weekly', 'monthly', 'all']).default('weekly'), scope: z.enum(['global', 'friends']).default('global') }) }),
  ah(async (req, res) => {
    const { period, scope } = req.valid.query;
    let userFilter = null;
    if (scope === 'friends' && req.user) userFilter = [req.user._id, ...req.user.friends];
    let rows;
    if (period === 'all') {
      const users = await User.find({ isBanned: false, ...(userFilter ? { _id: { $in: userFilter } } : {}) }).sort({ xp: -1, createdAt: 1 }).limit(50).select('username displayName xp equipped').lean();
      rows = users.map((u) => pub(u, u.xp));
    } else {
      const match = { day: { $gte: periodStart(period) }, ...(userFilter ? { user: { $in: userFilter } } : {}) };
      const agg = await XpEvent.aggregate([{ $match: match }, { $group: { _id: '$user', xp: { $sum: '$amount' } } }, { $match: { xp: { $gt: 0 } } }, { $sort: { xp: -1 } }, { $limit: 80 }]);
      const users = await User.find({ _id: { $in: agg.map((a) => a._id) }, isBanned: false }).select('username displayName xp equipped').lean();
      const map = new Map(users.map((u) => [sid(u), u]));
      rows = agg.filter((a) => map.has(sid(a._id))).slice(0, 50).map((a) => pub(map.get(sid(a._id)), a.xp));
    }
    const ranked = rows.map((row, i) => ({ rank: i + 1, ...row }));
    const me = req.user ? ranked.find((x) => x.id === sid(req.user)) ?? null : null;
    res.json({ period, scope, rows: ranked, me });
  })
);

export default r;
