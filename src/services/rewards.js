import { Achievement, User, UserProgress, Course, Module, XpEvent } from '../models/index.js';
import { applyActivity, COINS, currentHearts, dayKey, displayStreak, levelForXp } from '../lib/gamification.js';

/**
 * Mukofotlarni beradi (idempotent). Har bir item.key foydalanuvchi uchun faqat bir marta ishlaydi.
 * @param {string|object} userId
 * @param {Array<{key:string, reason:string, xp?:number, coins?:number, stats?:Record<string,number>}>} items
 * @param {{ activity?: boolean }} opts — activity=true bo'lsa streak yangilanadi
 */
export async function grant(userId, items = [], { activity = true } = {}) {
  const before = await User.findById(userId).select('xp coins streak');
  if (!before) return null;
  const today = dayKey();
  const gained = { xp: 0, coins: 0, items: [] };
  const inc = {};

  for (const item of items) {
    const xp = Math.max(0, Math.round(item.xp ?? 0));
    const coins = Math.max(0, Math.round(item.coins ?? 0));
    try {
      await XpEvent.create({ user: userId, key: item.key, reason: item.reason, amount: xp, coins, day: today });
    } catch (e) {
      if (e?.code === 11000) continue; // allaqachon berilgan
      throw e;
    }
    gained.xp += xp;
    gained.coins += coins;
    gained.items.push({ reason: item.reason, xp, coins });
    for (const [k, v] of Object.entries(item.stats ?? {})) inc[k] = (inc[k] ?? 0) + v;
  }

  let streakInfo = null;
  if (activity) {
    const { streak, firstToday, bonusXp } = applyActivity(before.streak, today);
    if (firstToday) {
      await User.updateOne({ _id: userId }, { $set: { streak }, $addToSet: { activityDays: today } });
      await User.updateOne({ _id: userId, 'activityDays.400': { $exists: true } }, { $pop: { activityDays: -1 } });
      if (bonusXp > 0) {
        try {
          await XpEvent.create({ user: userId, key: `streak:${today}`, reason: 'streak', amount: bonusXp, coins: 0, day: today });
          gained.xp += bonusXp;
          gained.items.push({ reason: 'streak', xp: bonusXp, coins: 0 });
        } catch (e) {
          if (e?.code !== 11000) throw e;
        }
      }
      streakInfo = streak;
    }
  }

  if (gained.xp || gained.coins || Object.keys(inc).length) {
    await User.updateOne({ _id: userId }, { $inc: { xp: gained.xp, coins: gained.coins, ...inc } });
  }

  const newAchievements = await checkAchievements(userId);
  const after = await User.findById(userId);
  const lvBefore = levelForXp(before.xp);
  const lvAfter = levelForXp(after.xp);
  return {
    gained: { xp: gained.xp, coins: gained.coins + newAchievements.reduce((s, a) => s + (a.rewardCoins ?? 0), 0), items: gained.items },
    levelUp: lvAfter.level > lvBefore.level ? lvAfter : null,
    achievements: newAchievements,
    streak: streakInfo,
    user: userSummary(after),
  };
}

async function courseLessonCount(userId, slug) {
  const course = await Course.findOne({ slug }).select('_id');
  if (!course) return { done: 0, complete: false };
  const p = await UserProgress.findOne({ user: userId, course: course._id }).select('lessons completedAt exams');
  return { done: (p?.lessons ?? []).filter((l) => l.completed).length, complete: !!p?.completedAt, progress: p, courseId: course._id };
}

/** Barcha yutuqlarni tekshiradi, yangilarini beradi */
export async function checkAchievements(userId) {
  const user = await User.findById(userId).select('xp stats streak achievements');
  const have = new Set(user.achievements.map((a) => a.key));
  const all = await Achievement.find().lean();
  const fresh = [];
  const cache = new Map();
  const course = async (slug) => {
    if (!cache.has(slug)) cache.set(slug, await courseLessonCount(userId, slug));
    return cache.get(slug);
  };

  for (const a of all) {
    if (have.has(a.key)) continue;
    const c = a.condition ?? {};
    const v = c.value ?? 1;
    let ok = false;
    switch (c.type) {
      case 'lessons': ok = user.stats.lessonsCompleted >= v; break;
      case 'firstCode': ok = user.stats.codeRuns >= 1 || user.stats.challengesCompleted >= 1; break;
      case 'challenges': ok = user.stats.challengesCompleted >= v; break;
      case 'perfectQuiz': ok = user.stats.perfectQuizzes >= v; break;
      case 'exams': ok = user.stats.examsPassed >= v; break;
      case 'projects': ok = user.stats.projectsCompleted >= v; break;
      case 'battles': ok = user.stats.battlesPlayed >= v; break;
      case 'streak': ok = (user.streak?.best ?? 0) >= v; break;
      case 'xp': ok = user.xp >= v; break;
      case 'courseLessons': ok = c.course ? (await course(c.course)).done >= v : false; break;
      case 'courseComplete': ok = c.course ? (await course(c.course)).complete : false; break;
      case 'moduleExam': {
        if (!c.course || !c.module) break;
        const info = await course(c.course);
        if (!info.courseId) break;
        const mod = await Module.findOne({ course: info.courseId, slug: c.module }).select('_id');
        ok = !!mod && (info.progress?.exams ?? []).some((e) => String(e.module) === String(mod._id) && e.passed);
        break;
      }
      case 'coursesCompleted': {
        const n = await UserProgress.countDocuments({ user: userId, completedAt: { $ne: null } });
        ok = n >= v;
        break;
      }
      default:
        ok = false;
    }
    if (ok) {
      const res = await User.updateOne(
        { _id: userId, 'achievements.key': { $ne: a.key } },
        { $push: { achievements: { key: a.key, unlockedAt: new Date() } }, $inc: { coins: a.rewardCoins ?? COINS.achievement } }
      );
      if (res.modifiedCount) fresh.push({ key: a.key, title: a.title, description: a.description, icon: a.icon, rarity: a.rarity, rewardCoins: a.rewardCoins });
    }
  }
  return fresh;
}

/** Klient uchun foydalanuvchi qisqacha ma'lumoti (shaxsiy maydonlarsiz) */
export function userSummary(u) {
  const today = dayKey();
  const h = currentHearts(u.hearts, u.heartsUpdatedAt);
  return {
    id: String(u._id),
    username: u.username,
    displayName: u.displayName,
    email: u.email,
    role: u.role,
    bio: u.bio,
    xp: u.xp,
    coins: u.coins,
    level: levelForXp(u.xp),
    hearts: h.hearts,
    heartsNextInMs: h.nextInMs,
    streak: { current: displayStreak(u.streak, today), best: u.streak?.best ?? 0, todayDone: u.streak?.lastDay === today },
    activityDays: (u.activityDays ?? []).slice(-120),
    achievements: (u.achievements ?? []).map((a) => ({ key: a.key, unlockedAt: a.unlockedAt })),
    inventory: u.inventory,
    equipped: u.equipped,
    settings: u.settings,
    stats: u.stats,
    battleBest: u.battleBest,
    friends: (u.friends ?? []).map(String),
    createdAt: u.createdAt,
  };
}

/** Ommaviy profil — email va boshqa shaxsiy ma'lumotlarsiz */
export function publicProfile(u) {
  return {
    id: String(u._id),
    username: u.username,
    displayName: u.displayName,
    bio: u.bio,
    xp: u.xp,
    level: levelForXp(u.xp),
    streak: { current: displayStreak(u.streak, dayKey()), best: u.streak?.best ?? 0 },
    achievements: (u.achievements ?? []).map((a) => ({ key: a.key, unlockedAt: a.unlockedAt })),
    equipped: u.equipped,
    stats: u.stats,
    activityDays: (u.activityDays ?? []).slice(-120),
    createdAt: u.createdAt,
  };
}
