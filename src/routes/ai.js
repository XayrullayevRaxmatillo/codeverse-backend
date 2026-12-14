import { Router } from 'express';
import { z } from 'zod';
import { Challenge, Lesson } from '../models/index.js';
import { requireAuth } from '../middleware/auth.js';
import { aiLimiter } from '../middleware/rateLimit.js';
import { validate } from '../middleware/validate.js';
import { ah } from '../lib/errors.js';
import { aiStatus, complete } from '../lib/ai/providers.js';
import { AI_MODES, buildSystemPrompt } from '../lib/ai/prompts.js';
import { levelForXp } from '../lib/gamification.js';
import { tx } from '../lib/i18n.js';

const r = Router();

r.get('/status', (_req, res) => {
  const s = aiStatus();
  res.json({ enabled: s.enabled, provider: s.provider, setup: s.enabled ? null : s.setup });
});

const chatSchema = z.object({
  mode: z.enum(AI_MODES).default('chat'),
  lang: z.enum(['uz', 'ru', 'en']).default('uz'),
  message: z.string().trim().max(4000).default(''),
  code: z.string().max(12_000).optional(),
  error: z.string().max(2000).optional(),
  lessonId: z.string().regex(/^[a-f0-9]{24}$/).optional(),
  challengeId: z.string().regex(/^[a-f0-9]{24}$/).optional(),
  history: z
    .array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().max(4000) }))
    .max(10)
    .default([]),
});

r.post(
  '/chat',
  requireAuth,
  aiLimiter,
  validate({ body: chatSchema }),
  ah(async (req, res) => {
    const { mode, lang, message, code, error, lessonId, challengeId, history } = req.valid.body;
    const [lesson, challenge] = await Promise.all([
      lessonId ? Lesson.findById(lessonId).select('title').lean() : null,
      challengeId ? Challenge.findById(challengeId).select('title instructions').lean() : null,
    ]);
    const system = buildSystemPrompt({
      mode,
      lang,
      level: levelForXp(req.user.xp),
      lessonTitle: lesson ? tx(lesson.title, lang) : null,
      challenge: challenge ? `${tx(challenge.title, lang)} — ${tx(challenge.instructions, lang).slice(0, 800)}` : null,
    });
    const parts = [];
    if (message) parts.push(message);
    if (code) parts.push(`\nCode:\n\`\`\`\n${code}\n\`\`\``);
    if (error) parts.push(`\nError message:\n\`\`\`\n${error}\n\`\`\``);
    if (!parts.length) parts.push(mode === 'generate' ? 'Generate a practice challenge for my level.' : 'Help me.');
    // Tarix navbatma-navbat bo'lishi kerak: user/assistant
    const msgs = [];
    for (const m of history) if (!msgs.length ? m.role === 'user' : msgs[msgs.length - 1].role !== m.role) msgs.push(m);
    if (msgs.length && msgs[msgs.length - 1].role === 'user') msgs.pop();
    msgs.push({ role: 'user', content: parts.join('\n') });
    const reply = await complete({ system, messages: msgs, maxTokens: mode === 'review' || mode === 'generate' ? 1600 : 1000 });
    res.json({ reply });
  })
);

export default r;
