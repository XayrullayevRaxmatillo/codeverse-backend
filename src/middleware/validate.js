import { badRequest } from '../lib/errors.js';

/** Zod sxemasi bilan req.body / req.query / req.params ni tekshiradi va tozalangan qiymatni qaytaradi */
export const validate = (schemas) => (req, _res, next) => {
  for (const part of ['body', 'query', 'params']) {
    if (!schemas[part]) continue;
    const r = schemas[part].safeParse(req[part] ?? {});
    if (!r.success) {
      const details = r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
      return next(badRequest('VALIDATION', details[0]?.message ?? 'Noto\'g\'ri ma\'lumot', details));
    }
    req.valid = { ...(req.valid || {}), [part]: r.data };
  }
  next();
};
