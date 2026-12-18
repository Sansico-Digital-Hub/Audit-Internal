import { getConfig } from './config-store';
import { normalizeNotifySettings } from './notify-settings';

export async function sendNotification(subject: string, text: string, meta: Record<string, unknown> = {}) {
  const settings = normalizeNotifySettings(await getConfig('autoCloseNotify'));
  const tasks: Promise<unknown>[] = [];

  if (settings.webhook) {
    tasks.push(
      fetch(settings.webhook, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...meta, subject, text, message: text }),
        signal: AbortSignal.timeout(10000),
      }).then((r) => {
        if (!r.ok) throw new Error(`webhook ${r.status}`);
      }),
    );
  }

  const emails = settings.emails
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const resend = process.env.RESEND_API_KEY;
  const from = process.env.NOTIFY_EMAIL_FROM || 'Audit Internal <onboarding@resend.dev>';
  if (emails.length && resend) {
    tasks.push(
      fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${resend}` },
        body: JSON.stringify({ from, to: emails, subject, text }),
        signal: AbortSignal.timeout(10000),
      }).then((r) => {
        if (!r.ok) throw new Error(`email ${r.status}`);
      }),
    );
  }

  if (!tasks.length) return false;
  const results = await Promise.allSettled(tasks);
  for (const result of results) {
    if (result.status === 'rejected') {
      console.error('[notify] gagal:', result.reason instanceof Error ? result.reason.message : result.reason);
    }
  }
  return results.some((r) => r.status === 'fulfilled');
}
