import { Router } from 'express';
import { z } from 'zod';
import { Course, Module, Question } from '../models/index.js';
import { requireAuth } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { ah, forbidden, notFound } from '../lib/errors.js';
import { gradeSet, publicQuestion } from '../lib/grading.js';
import { COINS, XP } from '../lib/gamification.js';
import { ensureProgress, getTree, refreshCourseCompletion } from '../services/courses.js';
import { grant } from '../services/rewards.js';
import { sid } from '../services/serialize.js';

const r = Router();
r.use(requireAuth);

async function examContext(moduleId, user) {
  const mod = await Module.findById(moduleId).lean();
  if (!mod) throw notFound('Modul');
  const course = await Course.findById(mod.course).lean();
  const { tree } = await getTree(course, user);
  const node = tree.modules.find((m) => m.id === sid(mod));
  return { mod, course, node };
}

r.get(
  '/:id/exam',
  ah(async (req, res) => {
    const { mod, course, node } = await examContext(req.params.id, req.user);
    if (!node || node.exam.status === 'locked') throw forbidden('Imtihon uchun avval moduldagi barcha darslarni tugating');
    const questions = await Question.find({ module: mod._id, source: 'exam' }).sort({ order: 1 }).lean();
    res.json({
      exam: {
        module: { id: sid(mod), title: mod.title, slug: mod.slug, passScore: mod.passScore },
        course: { slug: course.slug, title: course.title, color: course.color },
        status: node.exam.status,
        best: node.exam.best,
        attempts: node.exam.attempts,
        timeLimitSec: Math.max(300, questions.length * 60),
        questions: questions.map(publicQuestion),
      },
    });
  })
);

r.post(
  '/:id/exam',
  validate({ body: z.object({ answers: z.record(z.string(), z.unknown()).default({}) }) }),
  ah(async (req, res) => {
    const { mod, course, node } = await examContext(req.params.id, req.user);
    if (!node || node.exam.status === 'locked') throw forbidden('Imtihon hali ochilmagan');
    const questions = await Question.find({ module: mod._id, source: 'exam' }).sort({ order: 1 }).lean();
    // Imtihonda to'g'ri javoblar ochilmaydi — faqat to'g'ri/noto'g'ri va izoh
    const result = gradeSet(questions, req.valid.body.answers, { reveal: false });
    const passed = result.percent >= mod.passScore;
    const progress = await ensureProgress(req.user._id, course._id);
    let e = progress.exams.find((x) => sid(x.module) === sid(mod));
    if (!e) {
      progress.exams.push({ module: mod._id, attempts: 0 });
      e = progress.exams[progress.exams.length - 1];
    }
    e.attempts = (e.attempts ?? 0) + 1;
    e.best = Math.max(e.best ?? 0, result.percent);
    const items = [];
    if (passed && !e.passed) {
      e.passed = true;
      e.passedAt = new Date();
    }
    if (passed) items.push({ key: `exam:${sid(mod)}`, reason: 'exam', xp: XP.exam, coins: COINS.exam, stats: { 'stats.examsPassed': 1 } });
    await refreshCourseCompletion(progress);
    await progress.save();
    const reward = await grant(req.user._id, items);
    res.json({ result, passed, passScore: mod.passScore, best: e.best, reward });
  })
);

export default r;
