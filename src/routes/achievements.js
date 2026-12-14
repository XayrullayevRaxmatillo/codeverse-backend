import { Router } from 'express';
import { Achievement } from '../models/index.js';
import { optionalAuth } from '../middleware/auth.js';
import { ah } from '../lib/errors.js';

const r = Router();

r.get(
  '/',
  optionalAuth,
  ah(async (req, res) => {
    const all = await Achievement.find().sort({ createdAt: 1 }).lean();
    const mine = new Map((req.user?.achievements ?? []).map((a) => [a.key, a.unlockedAt]));
    res.json({
      achievements: all.map((a) => ({ key: a.key, title: a.title, description: a.description, icon: a.icon, rarity: a.rarity, rewardCoins: a.rewardCoins, condition: a.condition, unlocked: mine.has(a.key), unlockedAt: mine.get(a.key) ?? null })),
    });
  })
);

export default r;
