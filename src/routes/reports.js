import { Router } from 'express';
import { z } from 'zod';
import { Report } from '../models/index.js';
import { requireAuth } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { ah, badRequest } from '../lib/errors.js';

const r = Router();

r.post(
  '/',
  requireAuth,
  validate({
    body: z.object({
      targetType: z.enum(['lesson', 'question', 'challenge', 'user', 'other']),
      targetId: z.string().max(64).default(''),
      reason: z.enum(['error', 'unclear', 'offensive', 'bug', 'other']).default('error'),
      message: z.string().trim().max(1000).default(''),
    }),
  }),
  ah(async (req, res) => {
    const open = await Report.countDocuments({ user: req.user._id, status: 'open' });
    if (open >= 20) throw badRequest('TOO_MANY', 'Ochiq shikoyatlaringiz juda ko\'p');
    const report = await Report.create({ ...req.valid.body, user: req.user._id });
    res.status(201).json({ id: String(report._id) });
  })
);

export default r;
