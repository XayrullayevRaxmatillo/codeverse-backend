import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { Achievement, Certificate, Course, User, UserProgress, XpEvent } from '../models/index.js';
import { requireAuth } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { ah, badRequest, notFound } from '../lib/errors.js';
import { levelForXp } from '../lib/gamification.js';
import { SHOP_ITEMS, shopItem } from '../lib/shop.js';
import { publicProfile, userSummary } from '../services/rewards.js';
import { sid } from '../services/serialize.js';

const r = Router();

r.patch(
  '/me',
  requireAuth,
  validate({
    body: z.object({
      displayName: z.string().trim().min(2).max(50).optional(),
      bio: z.string().trim().max(280).optional(),
      settings: z.object({ lang: z.enum(['uz', 'ru', 'en']).optional(), theme: z.enum(['dark', 'light', 'system']).optional() }).optional(),
    }),
  }),
  ah(async (req, res) => {
    const { displayName, bio, settings } = req.valid.body;
    const $set = {};
    if (displayName !== undefined) $set.displayName = displayName;
    if (bio !== undefined) $set.bio = bio;
    if (settings?.lang) $set['settings.lang'] = settings.lang;
    if (settings?.theme) $set['settings.theme'] = settings.theme;
    await User.updateOne({ _id: req.user._id }, { $set });
    res.json({ user: userSummary(await User.findById(req.user._id)) });
  })
);

/** Statistika: kunlik XP (30 kun), kurslar bo'yicha progress */
r.get(
  '/me/stats',
  requireAuth,
  ah(async (req, res) => {
    const since = new Date(Date.now() - 30 * 86_400_000);
    const daily = await XpEvent.aggregate([
      { $match: { user: new mongoose.Types.ObjectId(String(req.user._id)), createdAt: { $gte: since } } },
      { $group: { _id: '$day', xp: { $sum: '$amount' } } },
      { $sort: { _id: 1 } },
    ]);
    const byReason = await XpEvent.aggregate([{ $match: { user: new mongoose.Types.ObjectId(String(req.user._id)) } }, { $group: { _id: '$reason', xp: { $sum: '$amount' }, n: { $sum: 1 } } }]);
    const progress = await UserProgress.find({ user: req.user._id }).populate('course', 'slug title color').lean();
    res.json({
      daily: daily.map((d) => ({ day: d._id, xp: d.xp })),
      byReason: byReason.map((b) => ({ reason: b._id, xp: b.xp, count: b.n })),
      courses: progress.filter((p) => p.course).map((p) => ({ slug: p.course.slug, title: p.course.title, color: p.course.color, completedLessons: p.lessons.filter((l) => l.completed).length, examsPassed: p.exams.filter((e) => e.passed).length, completed: !!p.completedAt })),
    });
  })
);

r.post(
  '/me/equip',
  requireAuth,
  validate({ body: z.object({ item: z.string().max(40) }) }),
  ah(async (req, res) => {
    const item = shopItem(req.valid.body.item);
    if (!item) throw notFound('Buyum');
    if (!req.user.inventory.includes(item.key)) throw badRequest('NOT_OWNED', 'Bu buyum sizda yo\'q');
    await User.updateOne({ _id: req.user._id }, { $set: { [`equipped.${item.type}`]: item.key } });
    res.json({ user: userSummary(await User.findById(req.user._id)) });
  })
);

// ---- Do'kon ----
r.get('/shop/items', (_req, res) => res.json({ items: SHOP_ITEMS }));

r.post(
  '/shop/buy',
  requireAuth,
  validate({ body: z.object({ item: z.string().max(40) }) }),
  ah(async (req, res) => {
    const item = shopItem(req.valid.body.item);
    if (!item) throw notFound('Buyum');
    if (req.user.inventory.includes(item.key)) throw badRequest('OWNED', 'Bu buyum allaqachon sizda');
    if (levelForXp(req.user.xp).level < item.minLevel) throw badRequest('LEVEL', `Bu buyum ${item.minLevel}-darajadan ochiladi`);
    // Atomik: tanga yetarli bo'lsagina yechiladi
    const upd = await User.updateOne({ _id: req.user._id, coins: { $gte: item.price }, inventory: { $ne: item.key } }, { $inc: { coins: -item.price }, $push: { inventory: item.key } });
    if (!upd.modifiedCount) throw badRequest('NO_COINS', 'Tanga yetarli emas');
    res.json({ user: userSummary(await User.findById(req.user._id)) });
  })
);

// ---- Do'stlar ----
r.get(
  '/me/friends',
  requireAuth,
  ah(async (req, res) => {
    const friends = await User.find({ _id: { $in: req.user.friends } }).select('username displayName xp equipped streak').lean();
    res.json({ friends: friends.map((f) => ({ id: sid(f), username: f.username, displayName: f.displayName, xp: f.xp, level: levelForXp(f.xp), equipped: f.equipped })) });
  })
);

r.post(
  '/me/friends',
  requireAuth,
  validate({ body: z.object({ username: z.string().trim().toLowerCase().min(3).max(24) }) }),
  ah(async (req, res) => {
    const friend = await User.findOne({ username: req.valid.body.username, isBanned: false }).select('_id');
    if (!friend) throw notFound('Foydalanuvchi');
    if (sid(friend) === sid(req.user)) throw badRequest('SELF', 'O\'zingizni qo\'sha olmaysiz');
    await User.updateOne({ _id: req.user._id }, { $addToSet: { friends: friend._id } });
    res.json({ user: userSummary(await User.findById(req.user._id)) });
  })
);

r.delete(
  '/me/friends/:id',
  requireAuth,
  ah(async (req, res) => {
    await User.updateOne({ _id: req.user._id }, { $pull: { friends: req.params.id } });
    res.json({ user: userSummary(await User.findById(req.user._id)) });
  })
);

// ---- Ommaviy profil ----
r.get(
  '/:username',
  ah(async (req, res) => {
    const u = await User.findOne({ username: String(req.params.username).toLowerCase(), isBanned: false }).lean();
    if (!u) throw notFound('Foydalanuvchi');
    const [certs, achievements, courses] = await Promise.all([
      Certificate.find({ user: u._id }).populate('course', 'slug color').lean(),
      Achievement.find({ key: { $in: u.achievements.map((a) => a.key) } }).lean(),
      Course.find({ isPublished: true }).select('slug title color').lean(),
    ]);
    const prog = await UserProgress.find({ user: u._id }).select('course lessons completedAt').lean();
    res.json({
      profile: publicProfile(u),
      certificates: certs.map((c) => ({ code: c.code, courseTitle: c.courseTitle, course: c.course?.slug, color: c.course?.color, issuedAt: c.issuedAt })),
      achievements: achievements.map((a) => ({ key: a.key, title: a.title, description: a.description, icon: a.icon, rarity: a.rarity, unlockedAt: u.achievements.find((x) => x.key === a.key)?.unlockedAt })),
      courses: courses.map((c) => {
        const p = prog.find((x) => sid(x.course) === sid(c));
        return { slug: c.slug, title: c.title, color: c.color, completedLessons: p ? p.lessons.filter((l) => l.completed).length : 0, completed: !!p?.completedAt };
      }),
    });
  })
);

export default r;
