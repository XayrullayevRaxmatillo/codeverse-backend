import { Router } from 'express';
import { z } from 'zod';
import { Challenge, Course, Lesson, UserProgress } from '../models/index.js';
import { requireAuth } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { ah, badRequest, forbidden, notFound } from '../lib/errors.js';
import { checkSubmission } from '../lib/rules.js';
import { COINS, XP } from '../lib/gamification.js';
import { canAccessLesson, ensureProgress, getTree, lessonEntry, maybeCompleteLesson, refreshCourseCompletion } from '../services/courses.js';
import { grant } from '../services/rewards.js';
import { challengePublic, courseBase, lessonEntryPublic, sid } from '../services/serialize.js';

const r = Router();
r.use(requireAuth);

const codeShape = z.object({
  html: z.string().max(30_000).default(''),
  css: z.string().max(30_000).default(''),
  js: z.string().max(30_000).default(''),
});

/** Loyihalar ro'yxati (har bir kursning yakuniy loyihasi) + amaliyot topshiriqlari */
r.get(
  '/',
  validate({ query: z.object({ kind: z.enum(['project', 'practice']).default('project') }) }),
  ah(async (req, res) => {
    const list = await Challenge.find({ kind: req.valid.query.kind }).populate('course', 'slug title color world order prerequisite comingSoon').lean();
    const out = [];
    for (const ch of list.sort((a, b) => (a.course?.order ?? 0) - (b.course?.order ?? 0))) {
      let status = 'available';
      if (ch.kind === 'project' && ch.course) {
        const { tree } = await getTree(ch.course, req.user);
        status = tree.project.status;
      }
      out.push({ ...challengePublic(ch), course: ch.course ? courseBase(ch.course) : null, status });
    }
    res.json({ challenges: out });
  })
);

async function projectStatus(ch, user) {
  const course = await Course.findById(ch.course).lean();
  const { tree } = await getTree(course, user);
  return tree.project.status;
}

r.get(
  '/:id',
  ah(async (req, res) => {
    const ch = await Challenge.findById(req.params.id).lean();
    if (!ch) throw notFound('Topshiriq');
    let status = 'available';
    let saved = null;
    if (ch.kind === 'project') {
      status = await projectStatus(ch, req.user);
      const p = await UserProgress.findOne({ user: req.user._id, course: ch.course }).select('projectCode').lean();
      saved = p?.projectCode?.html || p?.projectCode?.css || p?.projectCode?.js ? p.projectCode : null;
    }
    if (ch.kind === 'lesson') {
      const lesson = await Lesson.findById(ch.lesson).lean();
      if (!lesson || !(await canAccessLesson(lesson, req.user))) status = 'locked';
    }
    const course = ch.course ? await Course.findById(ch.course).lean() : null;
    res.json({ challenge: { ...challengePublic(ch), course: course ? courseBase(course) : null, status, savedCode: saved } });
  })
);

r.post(
  '/:id/submit',
  validate({ body: z.object({ code: codeShape, passed: z.literal(true) }) }),
  ah(async (req, res) => {
    const ch = await Challenge.findById(req.params.id).select('+rules').lean();
    if (!ch) throw notFound('Topshiriq');
    const { code } = req.valid.body;
    const check = checkSubmission(ch, code);
    if (!check.ok) {
      const failed = (ch.rules ?? []).filter((rule) => check.errors.includes(rule.p)).map((rule) => rule.d);
      throw badRequest('RULES_FAILED', 'Server tekshiruvi o\'tmadi: kod talablarga to\'liq mos emas', { failed, errors: check.errors.filter((e) => e === 'empty' || e === 'too_large') });
    }

    const items = [];
    let lessonProgress = null;
    let lessonCompleted = false;
    if (ch.kind === 'lesson') {
      const lesson = await Lesson.findById(ch.lesson).lean();
      if (!lesson || !(await canAccessLesson(lesson, req.user))) throw forbidden('Bu dars hali qulflangan');
      const progress = await ensureProgress(req.user._id, lesson.course);
      const entry = lessonEntry(progress, lesson._id);
      entry.challengeDone = true;
      entry.savedCode = code;
      items.push({ key: `ch:${sid(ch)}`, reason: 'challenge', xp: XP.challenge, coins: COINS.challenge, stats: { 'stats.challengesCompleted': 1 } });
      if (await maybeCompleteLesson(progress, lesson)) {
        items.push({ key: `lesson:${sid(lesson)}`, reason: 'lesson', xp: XP.lesson, coins: COINS.lesson, stats: { 'stats.lessonsCompleted': 1 } });
      }
      await refreshCourseCompletion(progress);
      await progress.save();
      lessonProgress = lessonEntryPublic(entry);
      lessonCompleted = entry.completed;
    } else if (ch.kind === 'project') {
      const status = await projectStatus(ch, req.user);
      if (status === 'locked') throw forbidden('Loyiha uchun avval barcha modul imtihonlarini topshiring');
      const progress = await ensureProgress(req.user._id, ch.course);
      progress.projectDone = true;
      progress.projectCode = code;
      await refreshCourseCompletion(progress);
      await progress.save();
      items.push({ key: `project:${sid(ch)}`, reason: 'project', xp: XP.project, coins: COINS.project, stats: { 'stats.projectsCompleted': 1, 'stats.challengesCompleted': 1 } });
    } else {
      items.push({ key: `ch:${sid(ch)}`, reason: 'challenge', xp: XP.challenge, coins: COINS.challenge, stats: { 'stats.challengesCompleted': 1 } });
    }
    const reward = await grant(req.user._id, items);
    res.json({ ok: true, explanation: ch.explanation, lessonCompleted, progress: lessonProgress, reward });
  })
);

r.put(
  '/:id/code',
  validate({ body: codeShape }),
  ah(async (req, res) => {
    const ch = await Challenge.findById(req.params.id).select('kind course').lean();
    if (!ch) throw notFound('Topshiriq');
    if (ch.kind !== 'project') throw badRequest('NOT_PROJECT', 'Faqat loyiha kodi saqlanadi');
    await UserProgress.updateOne({ user: req.user._id, course: ch.course }, { $set: { projectCode: req.valid.body } }, { upsert: true });
    res.json({ ok: true });
  })
);

export default r;
