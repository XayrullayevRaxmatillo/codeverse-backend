import { Router } from 'express';
import crypto from 'node:crypto';
import { z } from 'zod';
import { Certificate, Course, User } from '../models/index.js';
import { requireAuth } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { ah, badRequest, notFound } from '../lib/errors.js';
import { getTree } from '../services/courses.js';
import { renderCertificate } from '../lib/certificatePdf.js';
import { env } from '../config/env.js';
import { pickLang, tx } from '../lib/i18n.js';

const r = Router();

const newCode = () => `CV-${new Date().getFullYear()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
const view = (c) => ({ code: c.code, name: c.name, courseTitle: c.courseTitle, course: c.course?.slug ?? null, color: c.course?.color ?? null, issuedAt: c.issuedAt });

/** Ommaviy tekshirish: faqat ism, kurs va sana */
r.get(
  '/verify/:code',
  ah(async (req, res) => {
    const c = await Certificate.findOne({ code: String(req.params.code).toUpperCase() }).populate('course', 'slug color').lean();
    if (!c) throw notFound('Sertifikat');
    res.json({ certificate: view(c) });
  })
);

r.get(
  '/',
  requireAuth,
  ah(async (req, res) => {
    const list = await Certificate.find({ user: req.user._id }).populate('course', 'slug color').sort({ issuedAt: -1 }).lean();
    res.json({ certificates: list.map(view) });
  })
);

/** Sertifikat faqat barcha darslar, imtihonlar va yakuniy loyiha tugagandan keyin beriladi */
r.post(
  '/claim/:slug',
  requireAuth,
  ah(async (req, res) => {
    const course = await Course.findOne({ slug: req.params.slug }).lean();
    if (!course) throw notFound('Kurs');
    const existing = await Certificate.findOne({ user: req.user._id, course: course._id }).populate('course', 'slug color').lean();
    if (existing) return res.json({ certificate: view(existing) });
    const { tree } = await getTree(course, { _id: req.user._id, role: 'user' });
    if (!tree.complete) throw badRequest('NOT_COMPLETE', 'Sertifikat uchun barcha darslar, modul imtihonlari va yakuniy loyiha bajarilishi kerak');
    let cert;
    for (let i = 0; i < 5 && !cert; i++) {
      try {
        cert = await Certificate.create({ code: newCode(), user: req.user._id, course: course._id, name: req.user.displayName, courseTitle: course.title });
      } catch (e) {
        if (e?.code !== 11000) throw e;
        if (await Certificate.exists({ user: req.user._id, course: course._id })) break;
      }
    }
    const saved = await Certificate.findOne({ user: req.user._id, course: course._id }).populate('course', 'slug color').lean();
    res.status(201).json({ certificate: view(saved) });
  })
);

r.get(
  '/:code/pdf',
  validate({ query: z.object({ lang: z.string().optional() }) }),
  ah(async (req, res) => {
    const c = await Certificate.findOne({ code: String(req.params.code).toUpperCase() }).lean();
    if (!c) throw notFound('Sertifikat');
    const owner = await User.findById(c.user).select('settings').lean();
    const lang = pickLang(req.valid.query.lang ?? owner?.settings?.lang);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="codeverse-${c.code}.pdf"`);
    renderCertificate(res, { name: c.name, courseTitle: tx(c.courseTitle, lang), issuedAt: c.issuedAt, code: c.code, verifyUrl: `${env.CLIENT_URL}/verify/${c.code}`, lang });
  })
);

export default r;
