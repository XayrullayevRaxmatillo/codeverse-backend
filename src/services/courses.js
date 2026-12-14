import { Challenge, Course, Lesson, Module, Question, UserProgress } from '../models/index.js';
import { computeTree, isCourseUnlocked, lessonRequirementsMet } from '../lib/progressRules.js';

/** Kurs tuzilmasi: modullar + darslar (challenge bor/yo'q, savollar soni bilan) */
export async function loadStructure(courseId) {
  const [modules, lessons, challenges, quizCounts] = await Promise.all([
    Module.find({ course: courseId }).sort({ order: 1 }).lean(),
    Lesson.find({ course: courseId }).sort({ order: 1 }).select('-content -example').lean(),
    Challenge.find({ course: courseId, kind: 'lesson' }).select('lesson').lean(),
    Question.aggregate([{ $match: { course: courseId, source: 'lesson' } }, { $group: { _id: '$lesson', n: { $sum: 1 } } }]),
  ]);
  const withChallenge = new Set(challenges.map((c) => String(c.lesson)));
  const qc = new Map(quizCounts.map((q) => [String(q._id), q.n]));
  const lessonsByModule = {};
  for (const l of lessons) {
    l.hasChallenge = withChallenge.has(String(l._id));
    l.quizCount = qc.get(String(l._id)) ?? 0;
    (lessonsByModule[String(l.module)] ??= []).push(l);
  }
  return { modules, lessonsByModule, lessons };
}

export async function courseUnlocked(course, userId) {
  if (!course.prerequisite) return true;
  if (!userId) return false;
  const pre = await Course.findOne({ slug: course.prerequisite }).select('_id');
  if (!pre) return true;
  const [firstModule, prog] = await Promise.all([
    Module.findOne({ course: pre._id }).sort({ order: 1 }).select('_id'),
    UserProgress.findOne({ user: userId, course: pre._id }).select('exams').lean(),
  ]);
  return isCourseUnlocked(course, prog, firstModule?._id);
}

export async function getTree(course, user) {
  const structure = await loadStructure(course._id);
  const progress = user ? await UserProgress.findOne({ user: user._id, course: course._id }).lean() : null;
  const unlocked = user ? await courseUnlocked(course, user._id) : false;
  const tree = computeTree({
    modules: structure.modules,
    lessonsByModule: structure.lessonsByModule,
    progress,
    courseUnlocked: unlocked,
    unlockAll: user?.role === 'admin',
    guest: !user,
  });
  return { structure, progress, unlocked, tree };
}

export async function ensureProgress(userId, courseId) {
  return UserProgress.findOneAndUpdate({ user: userId, course: courseId }, { $setOnInsert: { user: userId, course: courseId } }, { upsert: true, new: true });
}

export function lessonEntry(progress, lessonId) {
  let entry = progress.lessons.find((l) => String(l.lesson) === String(lessonId));
  if (!entry) {
    progress.lessons.push({ lesson: lessonId, started: true });
    entry = progress.lessons[progress.lessons.length - 1];
  }
  return entry;
}

/** Talablar bajarilgan bo'lsa darsni tugallangan deb belgilaydi. true — hozir tugallandi */
export async function maybeCompleteLesson(progress, lesson) {
  const entry = lessonEntry(progress, lesson._id);
  if (entry.completed) return false;
  const [hasChallenge, quizCount] = await Promise.all([
    Challenge.exists({ lesson: lesson._id, kind: 'lesson' }),
    Question.countDocuments({ lesson: lesson._id, source: 'lesson' }),
  ]);
  if (!lessonRequirementsMet({ hasChallenge: !!hasChallenge, quizCount }, entry)) return false;
  entry.completed = true;
  entry.completedAt = new Date();
  return true;
}

/** Kurs to'liq tugallanganmi (darslar + imtihonlar + loyiha) — completedAt ni belgilaydi */
export async function refreshCourseCompletion(progress) {
  if (progress.completedAt) return false;
  const structure = await loadStructure(progress.course);
  const tree = computeTree({ modules: structure.modules, lessonsByModule: structure.lessonsByModule, progress, courseUnlocked: true });
  if (tree.complete) {
    progress.completedAt = new Date();
    return true;
  }
  return false;
}

/** Foydalanuvchi bu darsga kira oladimi (yopiq bo'lsa false) */
export async function canAccessLesson(lesson, user) {
  if (lesson.isGuest) return true;
  if (!user) return false;
  if (user.role === 'admin') return true;
  const course = await Course.findById(lesson.course);
  const { tree } = await getTree(course, user);
  const node = tree.modules.flatMap((m) => m.lessons).find((l) => l.id === String(lesson._id));
  return !!node && node.status !== 'locked';
}
