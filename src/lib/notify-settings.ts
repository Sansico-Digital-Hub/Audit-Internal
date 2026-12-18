export type NotifySettings = { webhook: string; emails: string };

export const DEFAULT_NOTIFY: NotifySettings = { webhook: '', emails: '' };

export function normalizeNotifySettings(value: unknown): NotifySettings {
  if (!value || typeof value !== 'object') return DEFAULT_NOTIFY;
  const v = value as { webhook?: unknown; emails?: unknown };
  return {
    webhook: typeof v.webhook === 'string' ? v.webhook.trim().slice(0, 1000) : '',
    emails: typeof v.emails === 'string' ? v.emails.trim().slice(0, 2000) : '',
  };
}
