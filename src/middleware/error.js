import mongoose from 'mongoose';
import { AppError } from '../lib/errors.js';
import { isProd } from '../config/env.js';

export function notFoundHandler(req, res) {
  res.status(404).json({ error: { code: 'NOT_FOUND', message: `Yo'l topilmadi: ${req.method} ${req.originalUrl}` } });
}

// eslint-disable-next-line no-unused-vars
export function errorHandler(err, _req, res, _next) {
  if (err instanceof AppError) {
    return res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
  }
  if (err instanceof mongoose.Error.CastError) {
    return res.status(400).json({ error: { code: 'BAD_ID', message: 'Noto\'g\'ri identifikator' } });
  }
  if (err instanceof mongoose.Error.ValidationError) {
    return res.status(400).json({ error: { code: 'VALIDATION', message: Object.values(err.errors)[0]?.message ?? 'Validatsiya xatosi' } });
  }
  if (err?.code === 11000) {
    return res.status(409).json({ error: { code: 'DUPLICATE', message: 'Bunday qiymat allaqachon mavjud', details: err.keyValue ? Object.keys(err.keyValue) : undefined } });
  }
  if (err?.type === 'entity.too.large') {
    return res.status(413).json({ error: { code: 'TOO_LARGE', message: 'So\'rov hajmi juda katta' } });
  }
  if (err?.type === 'entity.parse.failed') {
    return res.status(400).json({ error: { code: 'BAD_JSON', message: 'JSON formati noto\'g\'ri' } });
  }
  console.error(err);
  res.status(500).json({ error: { code: 'SERVER_ERROR', message: isProd ? 'Serverda xatolik' : String(err?.message || err) } });
}
