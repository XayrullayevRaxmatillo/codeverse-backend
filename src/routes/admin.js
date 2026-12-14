import { Router } from 'express';
import { z } from 'zod';
import { Achievement, Battle, Certificate, Challenge, Course, Lesson, Module, Question, Report, User, UserProgress, XpEvent } from '../models/index.js';
import { requireAdmin, requireAuth } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { ah, badRequest, notFound } from '../lib/errors.js';
import { dayKey, levelForXp } from '../lib/gamification.js';
import { sid } from '../services/serialize.js';

const r = Router();
r.use(requireAuth, requireAdmin);

const id = z.string().regex(/^[a-f0-9]{24}$/, 'Noto\'g\'ri ID');
const tri = z.object({ uz: z.string().max(20_000).default(''), ru: z.string().max(20_000).default(''), en: z.string().max(20_000).default('') });
const triReq = tri.refine((v) => v.uz || v.ru || v.en, 'Kamida bitta tilda matn kiriting');
const code = z.object({ html: z.string().max(30_000).default(''), css: z.string().max(30_000).default(''), js: z.string().max(30_000).default('') });
const slug = z.string().trim().toLowerCase().min(2).max(60).regex(/^[a-z0-9-]+$/, 'Slug: faqat a-z, 0-9 va -');
const idParam = { params: z.object({ id }) };

// ================= STATISTIKA =================
r.get(
  '/stats',
  ah(async (_req, res) => {
    const since = dayKey(new Date(Date.now() - 13 * 86_400_000));
    const [users, courses, lessons, challenges, questions, openReports, certificates, battles, activeToday, xpDaily, signups, admins] = await Promise.all([
      User.countDocuments(),
      Course.countDocuments(),
      Lesson.countDocuments(),
      Challenge.countDocuments(),
      Question.countDocuments(),
      Report.countDocuments({ status: 'open' }),
      Certificate.countDocuments(),
      Battle.countDocuments({ finishedAt: { $ne: null } }),
      XpEvent.distinct('user', { day: dayKey() }).then((a) => a.length),
      XpEvent.aggregate([{ $match: { day: { $gte: since } } }, { $group: { _id: '$day', xp: { $sum: '$amount' }, users: { $addToSet: '$user' } } }, { $sort: { _id: 1 } }]),
      User.aggregate([{ $match: { createdAt: { $gte: new Date(Date.now() - 14 * 86_400_000) } } }, { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } }, n: { $sum: 1 } } }, { $sort: { _id: 1 } }]),
      User.countDocuments({ role: 'admin' }),
    ]);
    const courseProgress = await UserProgress.aggregate([{ $group: { _id: '$course', learners: { $sum: 1 }, completed: { $sum: { $cond: [{ $ifNull: ['$completedAt', false] }, 1, 0] } } } }]);
    const courseDocs = await Course.find().select('slug title color').lean();
    res.json({
      totals: { users, admins, courses, lessons, challenges, questions, openReports, certificates, battles, activeToday },
      xpDaily: xpDaily.map((d) => ({ day: d._id, xp: d.xp, users: d.users.length })),
      signups: signups.map((s) => ({ day: s._id, count: s.n })),
      courses: courseDocs.map((c) => {
        const p = courseProgress.find((x) => sid(x._id) === sid(c));
        return { slug: c.slug, title: c.title, color: c.color, learners: p?.learners ?? 0, completed: p?.completed ?? 0 };
      }),
    });
  })
);

// ================= FOYDALANUVCHILAR =================
r.get(
  '/users',
  validate({ query: z.object({ q: z.string().max(60).default(''), page: z.coerce.number().int().min(1).default(1) }) }),
  ah(async (req, res) => {
    const { q, page } = req.valid.query;
    const esc = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const filter = q ? { $or: [{ username: new RegExp(esc, 'i') }, { email: new RegExp(esc, 'i') }, { displayName: new RegExp(esc, 'i') }] } : {};
    const [items, total] = await Promise.all([
      User.find(filter).sort({ createdAt: -1 }).skip((page - 1) * 20).limit(20).lean(),
      User.countDocuments(filter),
    ]);
    res.json({
      total,
      page,
      pages: Math.max(1, Math.ceil(total / 20)),
      users: items.map((u) => ({ id: sid(u), username: u.username, displayName: u.displayName, email: u.email, role: u.role, isBanned: u.isBanned, xp: u.xp, level: levelForXp(u.xp).level, coins: u.coins, createdAt: u.createdAt, lastLoginAt: u.lastLoginAt })),
    });
  })
);

r.patch(
  '/users/:id',
  validate({ ...idParam, body: z.object({ role: z.enum(['user', 'admin']).optional(), isBanned: z.boolean().optional() }) }),
  ah(async (req, res) => {
    if (req.params.id === sid(req.user)) throw badRequest('SELF', 'O\'z rolingiz yoki holatingizni o\'zgartira olmaysiz');
    const $set = { ...req.valid.body };
    const update = { $set };
    if ($set.isBanned) update.$inc = { tokenVersion: 1 }; // sessiyalarni yopish
    const u = await User.findByIdAndUpdate(req.params.id, update, { new: true });
    if (!u) throw notFound('Foydalanuvchi');
    res.json({ ok: true });
  })
);

// ================= KURSLAR =================
const courseBody = z.object({
  slug,
  world: z.string().trim().min(2).max(40),
  order: z.number().int().min(0).max(1000).default(0),
  title: triReq,
  description: tri.default({}),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#7C5CFC'),
  icon: z.string().max(30).default('code'),
  prerequisite: z.string().max(60).nullable().default(null),
  comingSoon: z.boolean().default(false),
  isPublished: z.boolean().default(true),
});

r.get('/courses', ah(async (_req, res) => res.json({ courses: (await Course.find().sort({ order: 1 }).lean()).map((c) => ({ ...c, id: sid(c) })) })));
r.post('/courses', validate({ body: courseBody }), ah(async (req, res) => res.status(201).json({ course: await Course.create(req.valid.body) })));
r.patch(
  '/courses/:id',
  validate({ ...idParam, body: courseBody.partial() }),
  ah(async (req, res) => {
    const c = await Course.findByIdAndUpdate(req.params.id, { $set: req.valid.body }, { new: true, runValidators: true });
    if (!c) throw notFound('Kurs');
    res.json({ course: c });
  })
);
r.delete(
  '/courses/:id',
  validate(idParam),
  ah(async (req, res) => {
    const c = await Course.findByIdAndDelete(req.params.id);
    if (!c) throw notFound('Kurs');
    await Promise.all([Module.deleteMany({ course: c._id }), Lesson.deleteMany({ course: c._id }), Challenge.deleteMany({ course: c._id }), Question.deleteMany({ course: c._id }), UserProgress.deleteMany({ course: c._id })]);
    res.json({ ok: true });
  })
);

// ================= MODULLAR =================
const moduleBody = z.object({ course: id, slug, order: z.number().int().min(0).max(1000).default(0), title: triReq, description: tri.default({}), passScore: z.number().int().min(1).max(100).default(70) });

r.get(
  '/modules',
  validate({ query: z.object({ course: id }) }),
  ah(async (req, res) => {
    const modules = await Module.find({ course: req.valid.query.course }).sort({ order: 1 }).lean();
    const lessons = await Lesson.find({ course: req.valid.query.course }).sort({ order: 1 }).select('title slug order module isGuest').lean();
    res.json({ modules: modules.map((m) => ({ ...m, id: sid(m), lessons: lessons.filter((l) => sid(l.module) === sid(m)).map((l) => ({ ...l, id: sid(l) })) })) });
  })
);
r.post('/modules', validate({ body: moduleBody }), ah(async (req, res) => res.status(201).json({ module: await Module.create(req.valid.body) })));
r.patch(
  '/modules/:id',
  validate({ ...idParam, body: moduleBody.omit({ course: true }).partial() }),
  ah(async (req, res) => {
    const m = await Module.findByIdAndUpdate(req.params.id, { $set: req.valid.body }, { new: true, runValidators: true });
    if (!m) throw notFound('Modul');
    res.json({ module: m });
  })
);
r.delete(
  '/modules/:id',
  validate(idParam),
  ah(async (req, res) => {
    const m = await Module.findByIdAndDelete(req.params.id);
    if (!m) throw notFound('Modul');
    const lessons = await Lesson.find({ module: m._id }).select('_id');
    const ids = lessons.map((l) => l._id);
    await Promise.all([Lesson.deleteMany({ module: m._id }), Challenge.deleteMany({ lesson: { $in: ids } }), Question.deleteMany({ $or: [{ module: m._id }, { lesson: { $in: ids } }] })]);
    res.json({ ok: true });
  })
);

// ================= DARSLAR =================
const lessonBody = z.object({
  module: id,
  slug,
  order: z.number().int().min(0).max(1000).default(0),
  title: triReq,
  content: tri.default({}),
  example: z.string().max(20_000).default(''),
  exampleMode: z.enum(['web', 'js', 'react']).default('web'),
  isGuest: z.boolean().default(false),
  minutes: z.number().int().min(1).max(120).default(8),
});

r.get(
  '/lessons/:id',
  validate(idParam),
  ah(async (req, res) => {
    const lesson = await Lesson.findById(req.params.id).lean();
    if (!lesson) throw notFound('Dars');
    const [challenge, questions] = await Promise.all([
      Challenge.findOne({ lesson: lesson._id }).select('+solution +rules').lean(),
      Question.find({ lesson: lesson._id }).sort({ order: 1 }).lean(),
    ]);
    res.json({ lesson: { ...lesson, id: sid(lesson) }, challenge: challenge ? { ...challenge, id: sid(challenge) } : null, questions: questions.map((q) => ({ ...q, id: sid(q) })) });
  })
);
r.post(
  '/lessons',
  validate({ body: lessonBody }),
  ah(async (req, res) => {
    const mod = await Module.findById(req.valid.body.module).lean();
    if (!mod) throw notFound('Modul');
    res.status(201).json({ lesson: await Lesson.create({ ...req.valid.body, course: mod.course }) });
  })
);
r.patch(
  '/lessons/:id',
  validate({ ...idParam, body: lessonBody.omit({ module: true }).partial() }),
  ah(async (req, res) => {
    const l = await Lesson.findByIdAndUpdate(req.params.id, { $set: req.valid.body }, { new: true, runValidators: true });
    if (!l) throw notFound('Dars');
    res.json({ lesson: l });
  })
);
r.delete(
  '/lessons/:id',
  validate(idParam),
  ah(async (req, res) => {
    const l = await Lesson.findByIdAndDelete(req.params.id);
    if (!l) throw notFound('Dars');
    await Promise.all([Challenge.deleteMany({ lesson: l._id }), Question.deleteMany({ lesson: l._id })]);
    res.json({ ok: true });
  })
);

// ================= TOPSHIRIQLAR =================
const challengeBody = z.object({
  key: z.string().trim().min(3).max(80),
  kind: z.enum(['lesson', 'project', 'practice']).default('lesson'),
  course: id.optional(),
  lesson: id.optional(),
  title: triReq,
  mode: z.enum(['web', 'js', 'react']).default('web'),
  instructions: triReq,
  starter: code.default({}),
  solution: code.default({}),
  tests: z.array(z.object({ d: tri, e: z.string().min(1).max(2000) })).max(20).default([]),
  rules: z
    .array(z.object({ p: z.string().min(1).max(500), f: z.string().max(5).optional(), t: z.enum(['html', 'css', 'js', 'all']).optional(), not: z.boolean().optional(), d: tri.default({}) }))
    .max(20)
    .default([]),
  hints: z.array(tri).max(5).default([]),
  explanation: tri.default({}),
  difficulty: z.enum(['easy', 'medium', 'hard']).default('easy'),
});

function checkRegexes(rules = []) {
  for (const rule of rules) {
    try {
      new RegExp(rule.p, rule.f ?? '');
    } catch {
      throw badRequest('BAD_REGEX', `Noto'g'ri regex: ${rule.p}`);
    }
  }
}

r.get(
  '/challenges',
  validate({ query: z.object({ kind: z.enum(['lesson', 'project', 'practice']).optional() }) }),
  ah(async (req, res) => {
    const list = await Challenge.find(req.valid.query.kind ? { kind: req.valid.query.kind } : {}).select('+solution +rules').sort({ createdAt: 1 }).limit(500).lean();
    res.json({ challenges: list.map((c) => ({ ...c, id: sid(c) })) });
  })
);
r.post(
  '/challenges',
  validate({ body: challengeBody }),
  ah(async (req, res) => {
    const body = req.valid.body;
    checkRegexes(body.rules);
    if (body.lesson && !body.course) body.course = (await Lesson.findById(body.lesson).select('course').lean())?.course;
    res.status(201).json({ challenge: await Challenge.create(body) });
  })
);
r.patch(
  '/challenges/:id',
  validate({ ...idParam, body: challengeBody.partial() }),
  ah(async (req, res) => {
    checkRegexes(req.valid.body.rules);
    const c = await Challenge.findByIdAndUpdate(req.params.id, { $set: req.valid.body }, { new: true, runValidators: true });
    if (!c) throw notFound('Topshiriq');
    res.json({ challenge: c });
  })
);
r.delete(
  '/challenges/:id',
  validate(idParam),
  ah(async (req, res) => {
    if (!(await Challenge.findByIdAndDelete(req.params.id))) throw notFound('Topshiriq');
    res.json({ ok: true });
  })
);

// ================= SAVOLLAR =================
const questionBody = z
  .object({
    key: z.string().trim().min(3).max(80),
    lesson: id.optional(),
    module: id.optional(),
    source: z.enum(['lesson', 'exam']).default('lesson'),
    order: z.number().int().min(0).max(1000).default(0),
    type: z.enum(['mcq', 'tf', 'fill', 'out', 'bug', 'order', 'match']),
    prompt: triReq,
    code: z.string().max(5000).default(''),
    options: z.array(tri).max(8).default([]),
    answer: z.union([z.number().int(), z.boolean()]).optional(),
    accept: z.array(z.string().max(500)).max(10).default([]),
    ci: z.boolean().optional(),
    lines: z.array(z.string().max(300)).max(12).default([]),
    pairs: z.array(z.object({ left: z.string().max(200), right: z.string().max(200) })).max(8).default([]),
    explanation: tri.default({}),
    difficulty: z.enum(['easy', 'medium', 'hard']).default('easy'),
  })
  .superRefine((q, ctx) => {
    const err = (message) => ctx.addIssue({ code: z.ZodIssueCode.custom, message });
    if ((q.type === 'mcq' || q.type === 'bug') && (q.options.length < 2 || !Number.isInteger(q.answer) || q.answer < 0 || q.answer >= q.options.length)) err('Variantlar (≥2) va to\'g\'ri javob indeksi kerak');
    if (q.type === 'tf' && typeof q.answer !== 'boolean') err('To\'g\'ri/noto\'g\'ri javob (boolean) kerak');
    if ((q.type === 'fill' || q.type === 'out') && !q.accept.length) err('Qabul qilinadigan javoblar kerak');
    if (q.type === 'order' && q.lines.length < 2) err('Kamida 2 qator kerak');
    if (q.type === 'match' && q.pairs.length < 2) err('Kamida 2 juftlik kerak');
    if (!q.lesson && !q.module) err('lesson yoki module ko\'rsatilishi kerak');
  });

async function resolveQuestionRefs(body) {
  if (body.lesson) {
    const l = await Lesson.findById(body.lesson).select('course module').lean();
    if (!l) throw notFound('Dars');
    return { ...body, course: l.course, module: l.module, source: 'lesson' };
  }
  const m = await Module.findById(body.module).select('course').lean();
  if (!m) throw notFound('Modul');
  return { ...body, course: m.course, source: 'exam' };
}

r.get(
  '/questions',
  validate({ query: z.object({ lesson: id.optional(), module: id.optional() }) }),
  ah(async (req, res) => {
    const { lesson, module } = req.valid.query;
    const filter = lesson ? { lesson } : module ? { module, source: 'exam' } : {};
    const list = await Question.find(filter).sort({ order: 1 }).limit(300).lean();
    res.json({ questions: list.map((q) => ({ ...q, id: sid(q) })) });
  })
);
r.post('/questions', validate({ body: questionBody }), ah(async (req, res) => res.status(201).json({ question: await Question.create(await resolveQuestionRefs(req.valid.body)) })));
r.patch(
  '/questions/:id',
  validate({ ...idParam, body: questionBody }),
  ah(async (req, res) => {
    const q = await Question.findByIdAndUpdate(req.params.id, { $set: await resolveQuestionRefs(req.valid.body) }, { new: true, runValidators: true });
    if (!q) throw notFound('Savol');
    res.json({ question: q });
  })
);
r.delete(
  '/questions/:id',
  validate(idParam),
  ah(async (req, res) => {
    if (!(await Question.findByIdAndDelete(req.params.id))) throw notFound('Savol');
    res.json({ ok: true });
  })
);

// ================= YUTUQLAR =================
const achievementBody = z.object({
  key: z.string().trim().min(2).max(60).regex(/^[a-z0-9_-]+$/),
  title: triReq,
  description: tri.default({}),
  icon: z.string().max(30).default('trophy'),
  condition: z.object({ type: z.string().min(2).max(30), value: z.number().int().min(0).default(1), course: z.string().max(60).nullable().optional(), module: z.string().max(60).optional() }),
  rewardCoins: z.number().int().min(0).max(10_000).default(20),
  rarity: z.enum(['common', 'rare', 'epic', 'legendary']).default('common'),
});

r.get('/achievements', ah(async (_req, res) => res.json({ achievements: (await Achievement.find().sort({ createdAt: 1 }).lean()).map((a) => ({ ...a, id: sid(a) })) })));
r.post('/achievements', validate({ body: achievementBody }), ah(async (req, res) => res.status(201).json({ achievement: await Achievement.create(req.valid.body) })));
r.patch(
  '/achievements/:id',
  validate({ ...idParam, body: achievementBody.partial() }),
  ah(async (req, res) => {
    const a = await Achievement.findByIdAndUpdate(req.params.id, { $set: req.valid.body }, { new: true, runValidators: true });
    if (!a) throw notFound('Yutuq');
    res.json({ achievement: a });
  })
);
r.delete(
  '/achievements/:id',
  validate(idParam),
  ah(async (req, res) => {
    if (!(await Achievement.findByIdAndDelete(req.params.id))) throw notFound('Yutuq');
    res.json({ ok: true });
  })
);

// ================= SHIKOYATLAR =================
r.get(
  '/reports',
  validate({ query: z.object({ status: z.enum(['open', 'resolved', 'dismissed', 'all']).default('open') }) }),
  ah(async (req, res) => {
    const { status } = req.valid.query;
    const list = await Report.find(status === 'all' ? {} : { status }).sort({ createdAt: -1 }).limit(200).populate('user', 'username displayName').lean();
    res.json({ reports: list.map((x) => ({ ...x, id: sid(x), user: x.user ? { username: x.user.username, displayName: x.user.displayName } : null })) });
  })
);
r.patch(
  '/reports/:id',
  validate({ ...idParam, body: z.object({ status: z.enum(['open', 'resolved', 'dismissed']), adminNote: z.string().max(1000).optional() }) }),
  ah(async (req, res) => {
    const x = await Report.findByIdAndUpdate(req.params.id, { $set: req.valid.body }, { new: true });
    if (!x) throw notFound('Shikoyat');
    res.json({ ok: true });
  })
);

export default r;
