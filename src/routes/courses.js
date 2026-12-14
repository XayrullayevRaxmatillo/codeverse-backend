import { Router } from 'express';
import { Certificate, Challenge, Course } from '../models/index.js';
import { optionalAuth } from '../middleware/auth.js';
import { ah, notFound } from '../lib/errors.js';
import { getTree } from '../services/courses.js';
import { courseBase, sid } from '../services/serialize.js';

const r = Router();

r.get(
  '/',
  optionalAuth,
  ah(async (req, res) => {
    const courses = await Course.find({ isPublished: true }).sort({ order: 1 }).lean();
    const out = [];
    for (const c of courses) {
      if (c.comingSoon) {
        out.push({ ...courseBase(c), unlocked: false, stats: null, complete: false, moduleCount: 0 });
        continue;
      }
      const { tree, unlocked, structure } = await getTree(c, req.user);
      const hasGuest = structure.lessons.some((l) => l.isGuest);
      out.push({
        ...courseBase(c),
        unlocked: req.user ? unlocked || req.user.role === 'admin' : hasGuest,
        guestAvailable: hasGuest,
        stats: tree.stats,
        complete: tree.complete,
        moduleCount: structure.modules.length,
        lessonCount: structure.lessons.length,
      });
    }
    res.json({ courses: out });
  })
);

r.get(
  '/:slug',
  optionalAuth,
  ah(async (req, res) => {
    const course = await Course.findOne({ slug: req.params.slug, isPublished: true }).lean();
    if (!course || course.comingSoon) throw notFound('Kurs');
    const { tree, unlocked, structure, progress } = await getTree(course, req.user);
    const project = await Challenge.findOne({ course: course._id, kind: 'project' }).select('key title difficulty').lean();
    const cert = req.user ? await Certificate.findOne({ user: req.user._id, course: course._id }).select('code').lean() : null;
    const modules = structure.modules.map((m, mi) => {
      const tm = tree.modules[mi];
      return {
        id: sid(m),
        slug: m.slug,
        order: m.order,
        title: m.title,
        description: m.description,
        passScore: m.passScore,
        unlocked: tm.unlocked,
        exam: tm.exam,
        done: tm.done,
        total: tm.total,
        lessons: (structure.lessonsByModule[sid(m)] ?? []).map((l, li) => ({
          id: sid(l),
          slug: l.slug,
          order: l.order,
          title: l.title,
          minutes: l.minutes,
          isGuest: l.isGuest,
          hasChallenge: l.hasChallenge,
          quizCount: l.quizCount,
          ...tm.lessons[li],
        })),
      };
    });
    res.json({
      course: {
        ...courseBase(course),
        unlocked: req.user ? unlocked || req.user.role === 'admin' : false,
        modules,
        project: project ? { id: sid(project), key: project.key, title: project.title, difficulty: project.difficulty, ...tree.project } : null,
        stats: tree.stats,
        complete: tree.complete,
        certificate: cert?.code ?? null,
        lastLesson: progress?.lastLesson ? sid(progress.lastLesson) : null,
      },
    });
  })
);

export default r;
