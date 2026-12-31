// Email through Brevo's API: the same texts as on WhatsApp, in a simple branded layout.
import type { Settings } from '../shared/types';
import { formatPhone } from '../shared/lib/utils';
import { env, missingKeys } from '../config/env';
import { logger } from './core';

async function brevo<T>(path: string, body?: object): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`https://api.brevo.com/v3/${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { 'api-key': env.BREVO_API_KEY!, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new Error('Brevo could not be reached. Try again in a few minutes.');
  }
  const data = (await res.json().catch(() => ({}))) as T & { code?: string; message?: string };
  if (res.ok) return data;
  logger.error({ status: res.status, code: data.code, message: data.message }, 'Brevo request failed');
  throw new Error(explain(res.status, data.message ?? ''));
}

/** Brevo's answers in words the owner can act on. */
function explain(status: number, message: string): string {
  if (/ip address/i.test(message)) return 'Brevo is blocking our server’s address. In Brevo, open Settings → Security → Authorized IPs and deactivate blocking.';
  if (status === 401) return 'The Brevo key is wrong or was deleted. Make a new API key in Brevo and put it in BREVO_API_KEY.';
  if (status === 402 || /credit/i.test(message)) return 'Today’s free emails on Brevo are used up (300 a day). They start again tomorrow.';
  if (/not yet activated|not activated/i.test(message)) return 'Brevo has not switched on sending for this account yet. Complete the company details in Brevo, or write to their support.';
  if (/sender/i.test(message)) return `Brevo does not accept ${env.EMAIL_FROM} as the sender. Add and confirm it in Brevo → Senders.`;
  return message || 'Brevo did not accept the email. Try again in a few minutes.';
}

export interface Email {
  to: string;
  subject: string;
  text: string;
  replyTo?: string;
  /** For the owner and the technicians, not for a customer: gets buttons to call the customer. */
  team?: boolean;
  /** Where the button leads when the text has no link of its own, e.g. /admin. */
  link?: string;
}

export async function sendEmail(m: Email, s: Settings): Promise<void> {
  await brevo('smtp/email', {
    sender: { email: env.EMAIL_FROM, name: env.EMAIL_FROM_NAME },
    to: [{ email: m.to }],
    // Brevo may replace a gmail.com sender with an address of its own, so replies are always pointed at the business.
    replyTo: { email: m.replyTo || s.email || env.EMAIL_FROM },
    subject: m.subject, textContent: m.text, htmlContent: emailHtml(m, s),
  });
}

export async function emailStatus(): Promise<{ from?: string; problem?: string; note?: string }> {
  if (missingKeys.email.length) return {};
  const from = env.EMAIL_FROM!.toLowerCase();
  const domain = from.split('@')[1] ?? '';
  try {
    const { senders = [] } = await brevo<{ senders?: { email: string; active: boolean }[] }>('senders');
    const mine = senders.find((x) => x.email.toLowerCase() === from);
    if (!mine) {
      const { domains = [] } = await brevo<{ domains?: { domain_name: string; authenticated: boolean }[] }>('senders/domains');
      if (!domains.some((d) => d.domain_name.toLowerCase() === domain && d.authenticated)) return { from, problem: `${from} is not a sender in this Brevo account yet. Add it in Brevo → Senders.` };
    } else if (!mine.active) return { from, problem: `${from} is not confirmed yet. Open the email Brevo sent there and confirm it.` };
    const free = /^(gmail|googlemail|yahoo|outlook|hotmail|live|icloud|rediffmail)\./.test(domain);
    return { from, note: free ? 'Emails go out from a brevosend.com address, because Gmail addresses cannot be verified for bulk sending. Replies still reach you. Your own domain removes this.' : undefined };
  } catch (e) {
    return { from, problem: (e as Error).message };
  }
}

// ---- layout --------------------------------------------------------------------------------------

const esc = (v: string) => v.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const PHONE = /\+91 \d{5} \d{5}/g;

/** Web addresses and phone numbers become links. */
const linked = (v: string) =>
  esc(v)
    .replace(/https?:\/\/[^\s<]+[^\s<.,;:]/g, (u) => `<a href="${u}" style="color:#0f5565;word-break:break-word">${u.includes('google.com/maps') ? 'open in Google Maps' : u}</a>`)
    .replace(PHONE, (n) => `<a href="tel:${n.replace(/\s/g, '')}" style="color:#0f5565;white-space:nowrap">${n}</a>`);

const button = (href: string, label: string, main = true) =>
  `<a href="${esc(href)}" style="display:inline-block;margin:14px 6px 0 0;${main ? 'background:#f57a23;color:#071f25;border:1px solid #f57a23' : 'background:#ffffff;color:#0b2d36;border:1px solid #cfd8da'};text-decoration:none;font-weight:600;padding:12px 22px;border-radius:999px">${label}</a>`;

const buttonLabel = (url: string) => (/\/admin\/?$/.test(url) ? 'Open the admin panel' : url.includes('/admin') ? 'Open in the admin panel' : url.includes('/q/') ? 'Open my page' : url.includes('/support') ? 'Follow my request' : url.includes('/refer') ? 'How it works' : 'Open the website');

/**
 * The message in the look of the website. A line that ends with a link to our own site becomes a
 * button. The owner and the technicians also get buttons to call the customer, or write on WhatsApp.
 */
export function emailHtml(m: Pick<Email, 'text' | 'team' | 'link'>, s: Settings): string {
  const site = s.siteUrl.replace(/\/$/, '');
  const ours = [s.phone, s.whatsapp, s.ownerWhatsapp].map((p) => (p ?? '').replace(/\D/g, '').slice(-10));
  const customer = m.team ? (m.text.match(PHONE) ?? []).find((n) => !ours.includes(n.replace(/\D/g, '').slice(-10))) : undefined;
  const digits = customer?.replace(/\D/g, '');
  let called = false;
  let opened = false;
  const blocks = m.text.split(/\n{2,}/);
  const parts = blocks.map((block) => {
    const buttons: string[] = [];
    if (customer && !called && block.includes(customer)) {
      called = true;
      buttons.push(button(`tel:+${digits}`, 'Call'), button(`https://wa.me/${digits}`, 'WhatsApp', false));
    }
    const lines = block.split('\n').flatMap((line) => {
      const own = /^(.*?):?\s(https?:\/\/\S+)$/.exec(line);
      if (!own || !own[2].startsWith(site)) return [linked(line)];
      opened = true;
      buttons.push(button(own[2], buttonLabel(own[2]), !customer));
      // "Open it here" says no more than the button does; a longer line is worth keeping.
      const words = own[1].replace(/ here$/, '');
      return words.split(' ').length > 3 ? [linked(`${words}.`)] : [];
    });
    const text = lines.join('<br>');
    return `<div style="margin:0 0 18px">${text}${buttons.length ? `${text ? '<br>' : ''}${buttons.join('')}` : ''}</div>`;
  });
  if (m.link && !opened) parts.push(`<div style="margin:0 0 18px">${button(site + m.link, buttonLabel(site + m.link))}</div>`);
  // The line an inbox shows next to the subject.
  const preview = (blocks[1] ?? blocks[0]).replace(/\n/g, ' · ').slice(0, 160);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="color-scheme" content="light"><meta name="format-detection" content="telephone=no"></head>
<body style="margin:0;background:#faf8f5;padding:24px 12px;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#0b2d36">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(preview)}${'&#847;&zwnj;&nbsp;'.repeat(40)}</div>
<div style="max-width:560px;margin:0 auto">
<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 16px"><tr>
<td><img src="${esc(site)}/icon-192.png" width="44" height="44" alt="" style="display:block;border-radius:12px;border:1px solid #ece7df"></td>
<td style="padding-left:12px;font-size:18px;font-weight:700;letter-spacing:.01em;color:#0b2d36">${esc(s.businessName)}</td>
</tr></table>
<div style="background:#ffffff;border:1px solid #ece7df;border-radius:20px;padding:26px 24px 8px;font-size:16px;line-height:1.6">${parts.join('\n')}</div>
<p style="margin:18px 4px;font-size:13px;line-height:1.7;color:#5b6f75">${m.team ? '' : 'You can answer this email to reach us.<br>'}${esc(s.tagline)}<br>${linked(formatPhone(s.phone))} &middot; ${esc(s.email)}<br>${esc(s.address)}</p>
</div></body></html>`;
}
