// Sends messages on WhatsApp and by email. Every message is kept as a Notice with how far it got,
// shown in Admin → Alerts. Which channel a message takes is decided by `route` in shared/lib/messages.ts.
import type { Notice, Settings } from '../shared/types';
import { asEmail, type NewNotice } from '../shared/lib/messages';
import { uid } from '../shared/lib/utils';
import { missingKeys } from '../config/env';
import { nowIso } from './core';
import { sendEmail } from './email';
import { sendTemplate } from './whatsapp';

/** Only the app alerts (the bell) count as unread. */
export const asNotice = (n: NewNotice): Notice => ({ ...n, id: uid('nt_'), at: nowIso(), status: n.channel === 'push' ? 'sent' : 'sending', read: n.channel !== 'push' });

async function deliver(n: Notice, s: Settings): Promise<Notice> {
  if (n.channel === 'push' || n.status === 'manual') return n;
  const off = missingKeys[n.channel].length > 0;
  if (off) return { ...n, status: 'off', error: `${n.channel === 'email' ? 'Email' : 'WhatsApp'} is not connected yet.` };
  if (!n.to) return { ...n, status: 'failed', error: 'There is no number or address to send it to.' };
  try {
    if (n.channel === 'email') {
      await sendEmail({ to: n.to, subject: n.title, text: n.body, replyTo: n.replyTo, team: n.audience !== 'customer', link: n.audience === 'owner' ? n.link : undefined }, s);
      return { ...n, status: 'sent', error: undefined };
    }
    if (!n.template) throw new Error('This message has no approved WhatsApp template.');
    return { ...n, status: 'sent', error: undefined, messageId: await sendTemplate(n.to, n.template) };
  } catch (e) {
    return { ...n, status: 'failed', error: (e as Error).message };
  }
}

/** Emails for the messages WhatsApp did not take, when the person's address is known. */
export const emailInstead = (missed: Notice[]): Notice[] =>
  missingKeys.email.length ? [] : missed.filter((n) => n.channel === 'whatsapp' && n.email && (n.status === 'off' || n.status === 'failed')).map((n) => asNotice(asEmail(n)));

/** Sends a batch and returns it with the outcomes. What WhatsApp did not take goes out by email. */
export async function deliverAll(list: Notice[], s: Settings): Promise<Notice[]> {
  const sent = await Promise.all(list.map((n) => deliver(n, s)));
  return [...sent, ...(await Promise.all(emailInstead(sent).map((n) => deliver(n, s))))];
}
