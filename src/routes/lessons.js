import { Router } from 'express';
import { z } from 'zod';
import { Challenge, Course, Lesson, Module, Question, UserProgress } from '../models/index.js';
import { optionalAuth, requireAuth } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { ah, badRequest, forbidden, notFound } from '../lib/errors.js';
import { gradeSet, publicQuestion } from '../lib/grading.js';
import { COINS, PASS_SCORE, XP } from '../lib/gamification.js';
import { canAccessLesson, ensureProgress, lessonEntry, maybeCompleteLesson, refreshCourseCompletion } from '../services/courses.js';
import { grant } from '../services/rewards.js';
import { challengePublic, lessonEntryPublic, sid } from '../services/serialize.js';

const r = Router();

const codeShape = z.object({
  html: z.string().max(30_000).default(''),
  css: z.string().max(30_000).default(''),
  js: z.string().max(30_000).default(''),
});
const answersShape = z.object({ answers: z.record(z.string(), z.unknown()).default({}) });

async function loadLesson(id) {
  const lesson = await Lesson.findById(id).lean();
  if (!lesson) throw notFound('Dars');
  return lesson;
}

/** Dars ko'rinishi (mehmon va foydalanuvchi uchun umumiy) */
async function lessonPayload(lesson, user) {
  const [course, module, siblings, challenge, questions] = await Promise.all([
    Course.findById(lesson.course).select('slug title color world').lean(),
    Module.findById(lesson.module).select('slug title order').lean(),
    Lesson.find({ course: lesson.course }).select('_id module order isGuest').lean(),
    Challenge.findOne({ lesson: lesson._id, kind: 'lesson' }).lean(),
    Question.find({ lesson: lesson._id, source: 'lesson' }).sort({ order: 1 }).lean(),
  ]);
  // Kurs ichidagi tartib: modul tartibi → dars tartibi
  const modules = await Module.find({ course: lesson.course }).select('_id order').lean();
  const mOrder = new Map(modules.map((m) => [sid(m), m.order]));
  const ordered = siblings.sort((a, b) => (mOrder.get(sid(a.module)) ?? 0) - (mOrder.get(sid(b.module)) ?? 0) || a.order - b.order);
  const idx = ordered.findIndex((l) => sid(l) === sid(lesson));
  const nextInModule = ordered[idx + 1] && sid(ordered[idx + 1].module) === sid(lesson.module) ? sid(ordered[idx + 1]) : null;
  let entry = null;
  if (user) {
    const progress = await UserProgress.findOne({ user: user._id, course: lesson.course });
    entry = progress?.lessons.find((l) => sid(l.lesson) === sid(lesson)) ?? null;
  }
  return {
    lesson: {
      id: sid(lesson),
      slug: lesson.slug,
      title: lesson.title,
      content: lesson.content,
      example: lesson.example,
      exampleMode: lesson.exampleMode,
      minutes: lesson.minutes,
      isGuest: lesson.isGuest,
      course: { id: sid(course), slug: course.slug, title: course.title, color: course.color, world: course.world },
      module: { id: sid(module), slug: module.slug, title: module.title, order: module.order },
      prevId: idx > 0 ? sid(ordered[idx - 1]) : null,
      nextId: nextInModule,
      isLastInModule: !nextInModule,
      position: { index: ordered.filter((l) => sid(l.module) === sid(lesson.module)).findIndex((l) => sid(l) === sid(lesson)) + 1, total: ordered.filter((l) => sid(l.module) === sid(lesson.module)).length },
    },
    challenge: challengePublic(challenge),
    quiz: questions.map(publicQuestion),
    progress: lessonEntryPublic(entry),
  };
}

// ---- Mehmon (guest) uchun ochiq darslar ----
export const publicRouter = Router();

publicRouter.get(
  '/guest-lessons',
  ah(async (_req, res) => {
    const lessons = await Lesson.find({ isGuest: true }).sort({ order: 1 }).select('_id title slug order module course minutes').lean();
    res.json({ lessons: lessons.map((l) => ({ id: sid(l), title: l.title, slug: l.slug, order: l.order, minutes: l.minutes, module: sid(l.module), course: sid(l.course) })) });
  })
);

publicRouter.get(
  '/lessons/:id',
  ah(async (req, res) => {
    const lesson = await loadLesson(req.params.id);
    if (!lesson.isGuest) throw forbidden('Bu dars uchun ro\'yxatdan o\'ting');
    res.json(await lessonPayload(lesson, null));
  })
);

publicRouter.post(
  '/lessons/:id/quiz',
  validate({ body: answersShape }),
  ah(async (req, res) => {
    const lesson = await loadLesson(req.params.id);
    if (!lesson.isGuest) throw forbidden('Bu dars uchun ro\'yxatdan o\'ting');
    const questions = await Question.find({ lesson: lesson._id, source: 'lesson' }).sort({ order: 1 }).lean();
    res.json({ result: gradeSet(questions, req.valid.body.answers), guest: true });
  })
);

// ---- Foydalanuvchi darslari ----
r.get(
  '/:id',
  optionalAuth,
  ah(async (req, res) => {
    const lesson = await loadLesson(req.params.id);
    if (!(await canAccessLesson(lesson, req.user))) throw forbidden(req.user ? 'Bu dars hali qulflangan' : 'Bu dars uchun ro\'yxatdan o\'ting');
    if (req.user) {
      const progress = await ensureProgress(req.user._id, lesson.course);
      lessonEntry(progress, lesson._id);
      progress.lastLesson = lesson._id;
      await progress.save();
    }
    res.json(await lessonPayload(lesson, req.user));
  })
);

/** Dars tugaganda XP berish (ikki marta berilmaydi) */
async function completionRewards(user, lesson, progress) {
  const items = [];
  const justCompleted = await maybeCompleteLesson(progress, lesson);
  if (justCompleted) items.push({ key: `lesson:${sid(lesson)}`, reason: 'lesson', xp: XP.lesson, coins: COINS.lesson, stats: { 'stats.lessonsCompleted': 1 } });
  await refreshCourseCompletion(progress);
  return { items, justCompleted };
}

r.post(
  '/:id/quiz',
  requireAuth,
  validate({ body: answersShape }),
  ah(async (req, res) => {
    const lesson = await loadLesson(req.params.id);
    if (!(await canAccessLesson(lesson, req.user))) throw forbidden('Bu dars hali qulflangan');
    const questions = await Question.find({ lesson: lesson._id, source: 'lesson' }).sort({ order: 1 }).lean();
    if (!questions.length) throw badRequest('NO_QUIZ', 'Bu darsda test yo\'q');
    const result = gradeSet(questions, req.valid.body.answers);
    const progress = await ensureProgress(req.user._id, lesson.course);
    const entry = lessonEntry(progress, lesson._id);
    entry.quizBest = Math.max(entry.quizBest ?? 0, result.percent);
    const items = [];
    if (result.percent >= PASS_SCORE) items.push({ key: `quiz:${sid(lesson)}`, reason: 'quiz', xp: XP.quiz, coins: COINS.quiz, stats: { 'stats.quizzesPassed': 1 } });
    if (result.percent === 100) items.push({ key: `perfect:${sid(lesson)}`, reason: 'perfect', xp: 0, stats: { 'stats.perfectQuizzes': 1 } });
    const done = await completionRewards(req.user, lesson, progress);
    await progress.save();
    const reward = await grant(req.user._id, [...items, ...done.items]);
    res.json({ result, passed: result.percent >= PASS_SCORE, lessonCompleted: lessonEntry(progress, lesson._id).completed, progress: lessonEntryPublic(lessonEntry(progress, lesson._id)), reward });
  })
);

r.post(
  '/:id/complete',
  requireAuth,
  ah(async (req, res) => {
    const lesson = await loadLesson(req.params.id);
    if (!(await canAccessLesson(lesson, req.user))) throw forbidden('Bu dars hali qulflangan');
    const progress = await ensureProgress(req.user._id, lesson.course);
    const done = await completionRewards(req.user, lesson, progress);
    await progress.save();
    const entry = lessonEntry(progress, lesson._id);
    if (!entry.completed) throw badRequest('REQUIREMENTS', 'Avval amaliy topshiriq va testni bajaring');
    const reward = await grant(req.user._id, done.items);
    res.json({ lessonCompleted: true, progress: lessonEntryPublic(entry), reward });
  })
);

r.put(
  '/:id/code',
  requireAuth,
  validate({ body: codeShape }),
  ah(async (req, res) => {
    const lesson = await loadLesson(req.params.id);
    const progress = await ensureProgress(req.user._id, lesson.course);
    const entry = lessonEntry(progress, lesson._id);
    entry.savedCode = req.valid.body;
    await progress.save();
    res.json({ ok: true });
  })
);

/** Mehmon progressini akkauntga ko'chirish (XP berilmaydi — faqat yo'l ochiladi) */
export const progressRouter = Router();

progressRouter.post(
  '/import-guest',
  requireAuth,
  validate({ body: z.object({ lessonIds: z.array(z.string().regex(/^[a-f0-9]{24}$/)).max(50) }) }),
  ah(async (req, res) => {
    const lessons = await Lesson.find({ _id: { $in: req.valid.body.lessonIds }, isGuest: true }).select('_id course').lean();
    let imported = 0;
    for (const l of lessons) {
      const progress = await ensureProgress(req.user._id, l.course);
      const entry = lessonEntry(progress, l._id);
      if (!entry.completed) {
        entry.completed = true;
        entry.completedAt = new Date();
        entry.quizBest = Math.max(entry.quizBest ?? 0, PASS_SCORE);
        entry.challengeDone = true;
        imported++;
      }
      await progress.save();
    }
    res.json({ imported });
  })
);

progressRouter.post(
  '/run',
  requireAuth,
  ah(async (req, res) => {
    const first = (req.user.stats?.codeRuns ?? 0) === 0;
    await req.user.updateOne({ $inc: { 'stats.codeRuns': 1 } });
    const reward = first ? await grant(req.user._id, [], { activity: false }) : null;
    res.json({ ok: true, reward });
  })
);

export default r;
