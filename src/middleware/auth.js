import jwt from 'jsonwebtoken';
import { env, isProd } from '../config/env.js';
import { User } from '../models/index.js';
import { forbidden, unauthorized } from '../lib/errors.js';

export const COOKIE = 'cv_token';

export function signToken(user) {
  return jwt.sign({ sub: String(user._id), v: user.tokenVersion ?? 0 }, env.JWT_SECRET, { expiresIn: env.JWT_EXPIRES_IN });
}

export function cookieOptions() {
  return {
    httpOnly: true,
    secure: isProd || env.COOKIE_SAMESITE === 'none',
    sameSite: env.COOKIE_SAMESITE,
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: '/',
  };
}

export function setAuthCookie(res, user) {
  const token = signToken(user);
  res.cookie(COOKIE, token, cookieOptions());
  return token;
}

export function clearAuthCookie(res) {
  const { maxAge, ...opts } = cookieOptions();
  res.clearCookie(COOKIE, opts);
}

function readToken(req) {
  const header = req.headers.authorization;
  if (header?.startsWith('Bearer ')) return header.slice(7);
  return req.cookies?.[COOKIE] ?? null;
}

async function resolveUser(req) {
  const token = readToken(req);
  if (!token) return null;
  let payload;
  try {
    payload = jwt.verify(token, env.JWT_SECRET);
  } catch {
    return null;
  }
  const user = await User.findById(payload.sub);
  if (!user || (user.tokenVersion ?? 0) !== payload.v) return null;
  return user;
}

export async function requireAuth(req, _res, next) {
  try {
    const user = await resolveUser(req);
    if (!user) return next(unauthorized());
    if (user.isBanned) return next(forbidden('Akkaunt bloklangan'));
    req.user = user;
    next();
  } catch (e) {
    next(e);
  }
}

export async function optionalAuth(req, _res, next) {
  try {
    const user = await resolveUser(req);
    if (user && !user.isBanned) req.user = user;
    next();
  } catch (e) {
    next(e);
  }
}

export function requireAdmin(req, _res, next) {
  if (req.user?.role !== 'admin') return next(forbidden('Faqat admin uchun'));
  next();
}
