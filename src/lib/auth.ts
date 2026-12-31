// Admin sign-in: the owner enters the admin password and gets a signed token, which the panel sends
// with every request.
import { createHash, timingSafeEqual } from 'node:crypto';
import type { RequestHandler } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../config/env';
import { HttpError } from './core';

const TOKEN_DAYS = 30;

export const issueToken = (): string => jwt.sign({ role: 'admin' }, env.JWT_SECRET, { expiresIn: `${TOKEN_DAYS}d` });

const digest = (s: string) => createHash('sha256').update(s).digest();

export function checkPassword(password: string): void {
  if (!env.ADMIN_PASSWORD) throw new HttpError(400, 'No admin password is set on the server yet (ADMIN_PASSWORD).');
  if (!timingSafeEqual(digest(password), digest(env.ADMIN_PASSWORD))) throw new HttpError(401, 'That password is not right.');
}

export const requireAdmin: RequestHandler = (req, _res, next) => {
  const header = req.header('authorization') ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token) return next(new HttpError(401, 'Please sign in.'));
  try {
    const claims = jwt.verify(token, env.JWT_SECRET, { algorithms: ['HS256'] });
    if (typeof claims === 'string' || claims.role !== 'admin') throw new Error('not an admin token');
    next();
  } catch {
    next(new HttpError(401, 'Your sign-in has expired. Please sign in again.'));
  }
};
