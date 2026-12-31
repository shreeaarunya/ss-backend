// Admin → Settings → Email and WhatsApp: what is connected, what is still missing, and the set-up
// steps that need more than keys.
import { testNotice } from '../shared/lib/messages';
import { env, missingKeys } from '../config/env';
import { HttpError, prisma } from '../lib/core';
import { emailStatus } from '../lib/email';
import { features } from '../lib/features';
import { asNotice } from '../lib/notify';
import { settings } from '../lib/store';
import * as wa from '../lib/whatsapp';
import { sendNow } from './alerts';

export async function connections(apiUrl: string) {
  const [email, whatsapp, reports] = await Promise.all([
    emailStatus(),
    wa.whatsappStatus(),
    prisma.item.count({ where: { collection: 'notices', OR: ['delivered', 'read'].map((status) => ({ data: { path: ['status'], equals: status } })) } }),
  ]);
  return {
    features: features(),
    email: { missing: missingKeys.email, ...email },
    whatsapp: { missing: missingKeys.whatsapp, ...whatsapp },
    reports: { missing: env.WHATSAPP_APP_SECRET ? [] : ['WHATSAPP_APP_SECRET'], url: `${apiUrl}/api/whatsapp/webhook`, token: wa.webhookToken, working: reports > 0 },
    uploads: { missing: missingKeys.uploads },
  };
}

/** Sends the owner a real test and says what happened. */
export async function sendTest(channel: 'whatsapp' | 'email') {
  const [n] = await sendNow([asNotice(testNotice(channel, await settings()))]);
  if (n.status !== 'sent') throw new HttpError(422, n.error ?? 'It could not be sent.');
  return { to: n.to };
}

const setUp = async <T>(run: () => Promise<T>): Promise<T> => {
  if (missingKeys.whatsapp.length) throw new HttpError(400, `Add ${missingKeys.whatsapp.join(', ')} on the server first.`);
  try {
    return await run();
  } catch (e) {
    throw new HttpError(422, (e as Error).message);
  }
};

export const registerNumber = (pin: string) => setUp(() => wa.registerNumber(pin));
export const submitTemplates = () => setUp(() => wa.submitTemplates());
