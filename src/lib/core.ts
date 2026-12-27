// Small building blocks: the database client, logging, errors and async route handlers.
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { PrismaClient } from '@prisma/client';
import pino from 'pino';
import { env } from '../config/env';

export const prisma = new PrismaClient();

export const logger = pino({
  level: env.NODE_ENV === 'test' ? 'silent' : 'info',
  transport: env.NODE_ENV === 'development' ? { target: 'pino-pretty' } : undefined,
  redact: ['req.headers.authorization', 'req.headers.cookie'],
});

/** An error with an HTTP status and a message that is safe to show to the visitor. */
export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/** Express 4 does not catch errors from async handlers; this passes them to the error handler. */
export const handle = (fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>): RequestHandler => (req, res, next) => {
  fn(req, res, next).catch(next);
};

export const nowIso = () => new Date().toISOString();
