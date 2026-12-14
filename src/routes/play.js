// O'yin rejimi, Jang (battle) rejimi va Kunlik challenge
import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { Battle, Course, Question, User, XpEvent } from '../models/index.js';
import { requireAuth } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { ah, badRequest, conflict, notFound } from '../lib/errors.js';
import { correctAnswerView, gradeQuestion, publicQuestion, seededShuffle } from '../lib/grading.js';
import { battleScore, battleXp, currentHearts, dayKey, HEARTS, XP } from '../lib/gamification.js';
import { courseUnlocked } from '../services/courses.js';
import { grant, userSummary } from '../services/rewards.js';
import { sid } from '../services/serialize.js';

const r = Router();
r.use(requireAuth);

const TYPES = ['mcq', 'tf', 'fill', 'out', 'bug', 'order', 'match'];
const TIME = { easy: 150, medium: 120, hard: 90 };
const DAILY_TIME = 120;
const ROUND = 10;

async function unlockedCourseIds(user, slug) {
  const courses = await Course.find({ isPublished: true, comingSoon: { $ne: true }, ...(slug ? { slug } : {}) }).lean();
  const ids = [];
  for (const c of courses) if (user.role === 'admin' || (await courseUnlocked(c, user._id))) ids.push(c._id);
  return ids;
}

async function sample(match, size) {
  return Question.aggregate([{ $match: match }, { $sample: { size } }]);
}

async function todayXp(userId, reason) {
  const [agg] = await XpEvent.aggregate([{ $match: { user: new mongoose.Types.ObjectId(String(userId)), day: dayKey(), reason } }, { $group: { _id: null, xp: { $sum: '$amount' } } }]);
  return agg?.xp ?? 0;
}

async function heartsOf(userId) {
  const u = await User.findById(userId).select('hearts heartsUpdatedAt');
  return { u, ...currentHearts(u.hearts, u.heartsUpdatedAt) };
}

// ================= O'YIN REJIMI =================
r.post(
  '/game/start',
  validate({ body: z.object({ course: z.string().max(40).optional(), type: z.enum(['mixed', ...TYPES]).default('mixed'), count: z.number().int().min(3).max(15).default(8) }) }),
  ah(async (req, res) => {
    const { course, type, count } = req.valid.body;
    const ids = await unlockedCourseIds(req.user, course);
    if (!ids.length) throw badRequest('NO_COURSES', 'Avval kursni oching');
    const match = { course: { $in: ids }, source: 'lesson', ...(type !== 'mixed' ? { type } : {}) };
    const qs = await sample(match, count);
    if (!qs.length) throw badRequest('NO_QUESTIONS', 'Bu turdagi savollar topilmadi');
    const battle = await Battle.create({ user: req.user._id, mode: 'game', questions: qs.map((q) => q._id), expiresAt: new Date(Date.now() + 60 * 60_000), day: dayKey(), course: course ?? null });
    const h = await heartsOf(req.user._id);
    await User.updateOne({ _id: req.user._id }, { $inc: { 'stats.gamesPlayed': 1 } });
    res.json({ game: { id: sid(battle), questions: qs.map(publicQuestion), hearts: h.hearts, heartsNextInMs: h.nextInMs } });
  })
);

r.post(
  '/game/:id/answer',
  validate({ body: z.object({ questionId: z.string().regex(/^[a-f0-9]{24}$/), answer: z.unknown() }) }),
  ah(async (req, res) => {
    const game = await Battle.findOne({ _id: req.params.id, user: req.user._id, mode: 'game' });
    if (!game) throw notFound('O\'yin');
    const { questionId, answer } = req.valid.body;
    if (!game.questions.some((q) => sid(q) === questionId)) throw badRequest('NOT_IN_GAME', 'Savol bu o\'yinda yo\'q');
    if (game.answered.includes(questionId)) throw conflict('ALREADY_ANSWERED', 'Bu savolga javob berilgan');
    const q = await Question.findById(questionId).lean();
    const correct = gradeQuestion(q, answer);
    game.answered.push(questionId);
    game.correct = (game.correct ?? 0) + (correct ? 1 : 0);
    if (game.answered.length >= game.questions.length) game.finishedAt = new Date();
    await game.save();

    const h = await heartsOf(req.user._id);
    let hearts = h.hearts;
    let reward = null;
    if (correct) {
      // Yuraklar tugagan bo'lsa ham o'ynash mumkin — faqat XP berilmaydi (jazolamaydigan tizim)
      if (hearts > 0 && (await todayXp(req.user._id, 'game')) < XP.gameDailyCap) {
        reward = await grant(req.user._id, [{ key: `game:${sid(game)}:${questionId}`, reason: 'game', xp: XP.gameCorrect, coins: 1 }]);
      }
    } else if (hearts > 0) {
      hearts -= 1;
      await User.updateOne({ _id: req.user._id }, { $set: { hearts, heartsUpdatedAt: hearts === HEARTS.max - 1 ? new Date() : h.updatedAt } });
    }
    const after = await heartsOf(req.user._id);
    res.json({ correct, explanation: q.explanation, answer: correctAnswerView(q), hearts: after.hearts, heartsNextInMs: after.nextInMs, reward, finished: !!game.finishedAt, score: game.correct });
  })
);

r.post(
  '/hearts/refill',
  ah(async (req, res) => {
    const COST = 30;
    const h = await heartsOf(req.user._id);
    if (h.hearts >= HEARTS.max) throw badRequest('FULL', 'Yuraklar to\'la');
    const upd = await User.updateOne({ _id: req.user._id, coins: { $gte: COST } }, { $inc: { coins: -COST }, $set: { hearts: HEARTS.max, heartsUpdatedAt: new Date() } });
    if (!upd.modifiedCount) throw badRequest('NO_COINS', `Tanga yetarli emas (${COST} kerak)`);
    res.json({ user: userSummary(await User.findById(req.user._id)) });
  })
);

// ================= JANG REJIMI =================
function comboMax(questions, answers) {
  let cur = 0;
  let best = 0;
  for (const q of questions) {
    if (gradeQuestion(q, answers[sid(q)])) best = Math.max(best, ++cur);
    else cur = 0;
  }
  return best;
}

r.post(
  '/battle/start',
  validate({ body: z.object({ difficulty: z.enum(['easy', 'medium', 'hard']).default('easy'), course: z.string().max(40).optional() }) }),
  ah(async (req, res) => {
    const { difficulty, course } = req.valid.body;
    const ids = await unlockedCourseIds(req.user, course);
    if (!ids.length) throw badRequest('NO_COURSES', 'Avval kursni oching');
    let qs = await sample({ course: { $in: ids }, source: 'lesson', difficulty }, ROUND);
    if (qs.length < ROUND) {
      const more = await sample({ course: { $in: ids }, source: 'lesson', _id: { $nin: qs.map((q) => q._id) } }, ROUND - qs.length);
      qs = [...qs, ...more];
    }
    const battle = await Battle.create({ user: req.user._id, mode: 'battle', difficulty, questions: qs.map((q) => q._id), timeLimitSec: TIME[difficulty], expiresAt: new Date(Date.now() + (TIME[difficulty] + 15) * 1000), day: dayKey(), course: course ?? null });
    res.json({ battle: { id: sid(battle), difficulty, timeLimitSec: TIME[difficulty], questions: qs.map(publicQuestion), best: req.user.battleBest?.[difficulty] ?? 0 } });
  })
);

async function finishBattle(req, res, mode) {
  const battle = await Battle.findOne({ _id: req.params.id, user: req.user._id, mode });
  if (!battle) throw notFound('Jang');
  if (battle.finishedAt) throw conflict('FINISHED', 'Bu jang allaqachon yakunlangan');
  const answers = req.valid.body.answers;
  const questions = await Question.find({ _id: { $in: battle.questions } }).lean();
  const ordered = battle.questions.map((id) => questions.find((q) => sid(q) === sid(id))).filter(Boolean);
  const now = Date.now();
  const elapsedMs = now - battle.startedAt.getTime();
  const limitMs = battle.timeLimitSec * 1000;
  const late = elapsedMs > limitMs + 10_000;
  const results = ordered.map((q) => ({ id: sid(q), correct: !late && gradeQuestion(q, answers[sid(q)]), explanation: q.explanation, answer: correctAnswerView(q) }));
  const correct = results.filter((x) => x.correct).length;
  const score = late ? 0 : battleScore({ correct, total: ordered.length, timeLeftMs: Math.max(0, limitMs - elapsedMs), difficulty: battle.difficulty, streakMax: comboMax(ordered, answers) });
  battle.finishedAt = new Date();
  battle.correct = correct;
  battle.score = score;
  const bestKey = mode === 'daily' ? 'daily' : battle.difficulty;
  const prevBest = req.user.battleBest?.[bestKey] ?? 0;
  const newBest = score > prevBest;
  if (newBest) await User.updateOne({ _id: req.user._id }, { $set: { [`battleBest.${bestKey}`]: score } });
  const cap = XP.battleDailyCap - (await todayXp(req.user._id, 'battle'));
  const xp = Math.max(0, Math.min(cap, battleXp({ correct, total: ordered.length, difficulty: battle.difficulty }) + (mode === 'daily' && correct > 0 ? 25 : 0)));
  battle.xpAwarded = xp;
  await battle.save();
  const reward = await grant(req.user._id, [{ key: `battle:${sid(battle)}`, reason: 'battle', xp, coins: Math.floor(correct / 2), stats: { 'stats.battlesPlayed': 1 } }]);
  res.json({ result: { results, correct, total: ordered.length, score, late, elapsedMs, best: Math.max(prevBest, score), newBest }, reward });
}

r.post('/battle/:id/finish', validate({ body: z.object({ answers: z.record(z.string(), z.unknown()).default({}) }) }), ah((req, res) => finishBattle(req, res, 'battle')));

// ================= KUNLIK CHALLENGE =================
async function dailyQuestions(day) {
  const all = await Question.find({ source: 'lesson', difficulty: { $in: ['easy', 'medium'] } }).select('_id').sort({ _id: 1 }).lean();
  const picked = seededShuffle(all.map((q) => sid(q)), `daily:${day}`).slice(0, ROUND);
  const qs = await Question.find({ _id: { $in: picked } }).lean();
  return picked.map((id) => qs.find((q) => sid(q) === id)).filter(Boolean);
}

r.get(
  '/daily',
  ah(async (req, res) => {
    const day = dayKey();
    const mine = await Battle.findOne({ user: req.user._id, mode: 'daily', day }).lean();
    const top = await Battle.find({ mode: 'daily', day, finishedAt: { $ne: null } }).sort({ score: -1, finishedAt: 1 }).limit(10).populate('user', 'username displayName equipped xp').lean();
    res.json({
      daily: {
        day,
        played: !!mine?.finishedAt,
        inProgress: !!mine && !mine.finishedAt && mine.expiresAt > new Date(),
        score: mine?.score ?? null,
        correct: mine?.correct ?? null,
        best: req.user.battleBest?.daily ?? 0,
        top: top.filter((b) => b.user).map((b) => ({ username: b.user.username, displayName: b.user.displayName, avatar: b.user.equipped?.avatar, score: b.score, correct: b.correct })),
      },
    });
  })
);

r.post(
  '/daily/start',
  ah(async (req, res) => {
    const day = dayKey();
    const existing = await Battle.findOne({ user: req.user._id, mode: 'daily', day });
    if (existing?.finishedAt || (existing && existing.expiresAt < new Date())) throw conflict('ALREADY_PLAYED', 'Bugungi challenge bajarilgan. Ertaga yangisi!');
    const qs = await dailyQuestions(day);
    if (!qs.length) throw badRequest('NO_QUESTIONS', 'Savollar topilmadi');
    const battle = existing ?? (await Battle.create({ user: req.user._id, mode: 'daily', difficulty: 'medium', questions: qs.map((q) => q._id), timeLimitSec: DAILY_TIME, expiresAt: new Date(Date.now() + (DAILY_TIME + 15) * 1000), day }));
    const remaining = Math.max(0, battle.timeLimitSec - Math.floor((Date.now() - battle.startedAt.getTime()) / 1000));
    res.json({ battle: { id: sid(battle), difficulty: 'medium', timeLimitSec: remaining, questions: qs.map(publicQuestion), best: req.user.battleBest?.daily ?? 0 } });
  })
);

r.post('/daily/:id/finish', validate({ body: z.object({ answers: z.record(z.string(), z.unknown()).default({}) }) }), ah((req, res) => finishBattle(req, res, 'daily')));

export default r;
