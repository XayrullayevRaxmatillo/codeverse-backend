export class AppError extends Error {
  constructor(status, code, message, details) {
    super(message || code);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}
export const badRequest = (code, msg, details) => new AppError(400, code, msg, details);
export const unauthorized = (msg = 'Avtorizatsiya talab qilinadi') => new AppError(401, 'UNAUTHORIZED', msg);
export const forbidden = (msg = 'Ruxsat yo\'q') => new AppError(403, 'FORBIDDEN', msg);
export const notFound = (what = 'Resurs') => new AppError(404, 'NOT_FOUND', `${what} topilmadi`);
export const conflict = (code, msg) => new AppError(409, code, msg);

/** async route'lar uchun o'ram */
export const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
