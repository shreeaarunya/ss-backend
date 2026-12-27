// Admin sign-in. Sankesh signs in with Google (only addresses in ADMIN_EMAILS are let in) or with
// the admin password; either way he gets a signed token the admin panel sends with every request.
import { createHash, timingSafeEqual } from 'node:crypto';
import type { RequestHandler } from 'express';
import jwt from 'jsonwebtoken';
import { OAuth2Client } from 'google-auth-library';
import { adminEmails, env, features } from '../config/env';
import { HttpError } from './core';

const TOKEN_DAYS = 30;
const google = new OAuth2Client();

export interface AdminClaims {
  sub: string;
  name?: string;
  role: 'admin';
}

export function issueToken(email: string, name?: string): string {
  return jwt.sign({ sub: email, name, role: 'admin' } satisfies AdminClaims, env.JWT_SECRET, { expiresIn: `${TOKEN_DAYS}d` });
}

export async function verifyGoogle(credential: string): Promise<{ email: string; name?: string }> {
  if (!features.google) throw new HttpError(400, 'Google sign-in is not set up.');
  let payload;
  try {
    const ticket = await google.verifyIdToken({ idToken: credential, audience: env.GOOGLE_CLIENT_ID });
    payload = ticket.getPayload();
  } catch {
    throw new HttpError(401, 'Google could not confirm this sign-in. Please try again.');
  }
  const email = payload?.email?.toLowerCase();
  if (!email || !payload?.email_verified) throw new HttpError(401, 'This Google account has no confirmed email address.');
  if (!adminEmails.includes(email)) throw new HttpError(403, `${email} is not allowed into the admin panel.`);
  return { email, name: payload.name };
}

const digest = (s: string) => createHash('sha256').update(s).digest();

export function checkPassword(password: string): boolean {
  if (!env.ADMIN_PASSWORD) return false;
  return timingSafeEqual(digest(password), digest(env.ADMIN_PASSWORD));
}

export const requireAdmin: RequestHandler = (req, _res, next) => {
  const header = req.header('authorization') ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token) return next(new HttpError(401, 'Please sign in.'));
  try {
    const claims = jwt.verify(token, env.JWT_SECRET) as AdminClaims;
    if (claims.role !== 'admin') throw new Error('not an admin token');
    withAdmin(req).admin = claims;
    next();
  } catch {
    next(new HttpError(401, 'Your sign-in has expired. Please sign in again.'));
  }
};

/** The signed-in admin on this request. */
export const withAdmin = (req: unknown) => req as { admin?: AdminClaims };
