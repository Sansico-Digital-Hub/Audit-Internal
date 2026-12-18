import { NextResponse } from 'next/server';
import { readSession } from '@/lib/auth';
import { getConfig, setConfig } from '@/lib/config-store';
import { normalizeAutoClose } from '@/lib/auto-close-schedule';
import { normalizeNotifySettings } from '@/lib/notify-settings';

export async function GET() {
  const s = await readSession();
  if (!s || s.role !== 'admin') return NextResponse.json({ error: 'Hanya admin.' }, { status: 403 });
  const autoClose = normalizeAutoClose(await getConfig('autoCloseSchedule'));
  const notify = normalizeNotifySettings(await getConfig('autoCloseNotify'));
  return NextResponse.json({ autoClose, notify }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function PUT(req: Request) {
  const s = await readSession();
  if (!s || s.role !== 'admin') return NextResponse.json({ error: 'Hanya admin.' }, { status: 403 });
  const b = await req.json().catch(() => ({}));
  const day = Number(b?.day);
  const time = String(b?.time ?? '');
  if (!Number.isInteger(day) || day < 1 || day > 7 || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
    return NextResponse.json({ error: 'Hari atau jam tidak valid.' }, { status: 400 });
  }
  const currentNotify = normalizeNotifySettings(await getConfig('autoCloseNotify'));
  const notify = normalizeNotifySettings({
    webhook: typeof b.webhook === 'string' ? b.webhook : currentNotify.webhook,
    emails: typeof b.emails === 'string' ? b.emails : currentNotify.emails,
  });
  if (notify.webhook && !/^https?:\/\//i.test(notify.webhook)) {
    return NextResponse.json({ error: 'URL webhook harus diawali http:// atau https://.' }, { status: 400 });
  }
  const autoClose = { day, time };
  await setConfig('autoCloseSchedule', autoClose);
  await setConfig('autoCloseNotify', notify);
  return NextResponse.json({ ok: true, autoClose, notify });
}
