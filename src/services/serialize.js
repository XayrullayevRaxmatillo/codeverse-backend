export const sid = (v) => (v ? String(v._id ?? v) : null);

export function courseBase(c) {
  return {
    id: sid(c),
    slug: c.slug,
    world: c.world,
    order: c.order,
    title: c.title,
    description: c.description,
    color: c.color,
    icon: c.icon,
    prerequisite: c.prerequisite,
    comingSoon: !!c.comingSoon,
  };
}

export function challengePublic(ch) {
  if (!ch) return null;
  return {
    id: sid(ch),
    key: ch.key,
    kind: ch.kind,
    title: ch.title,
    mode: ch.mode,
    instructions: ch.instructions,
    starter: ch.starter ?? { html: '', css: '', js: '' },
    tests: (ch.tests ?? []).map((t) => ({ d: t.d, e: t.e })),
    hints: ch.hints ?? [],
    explanation: ch.explanation,
    difficulty: ch.difficulty,
  };
}

export function lessonEntryPublic(e) {
  if (!e) return { started: false, completed: false, quizBest: null, challengeDone: false, savedCode: null };
  return {
    started: !!e.started,
    completed: !!e.completed,
    quizBest: e.quizBest ?? null,
    challengeDone: !!e.challengeDone,
    savedCode: e.savedCode && (e.savedCode.html || e.savedCode.css || e.savedCode.js) ? { html: e.savedCode.html ?? '', css: e.savedCode.css ?? '', js: e.savedCode.js ?? '' } : null,
  };
}
