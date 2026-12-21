import { eq } from 'drizzle-orm';
import { db } from './db';
import { audits, deptAudits } from './db/schema';
import { getConfig, setConfig } from './config-store';
import type { Finding } from './types';
import { wibClock } from './wib';
import { autoCloseDayLabel, autoCloseMinutes, nextAutoCloseAt, normalizeAutoClose, type AutoCloseSchedule } from './auto-close-schedule';
import { normalizeNotifySettings } from './notify-settings';
import { sendNotification } from './notify';
import { logFindingEvent } from './trail';

const KEY = 'autoCloseLastRun';
const LATE_NOTE = 'Tidak submit tepat waktu';

function cutoffMs(date: string, time: string) {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = time.split(':').map(Number);
  return Date.UTC(y, m - 1, d, hh - 7, mm, 0);
}

export function closeLateFinds(finds: unknown, date: string): Record<string, Finding> | null {
  if (!finds || typeof finds !== 'object') return null;
  const out = { ...(finds as Record<string, Finding>) };
  let changed = false;
  for (const [n, f] of Object.entries(out)) {
    if (!f || typeof f !== 'object' || (f.status || 'Open') === 'Closed') continue;
    const noPlan = !(f.plan || '').trim();
    const noEvidence = !(f.donePhotos || []).length;
    out[n] = {
      ...f,
      status: 'Closed',
      closedAt: date,
      closeType: 'auto',
      closeNote: noPlan && noEvidence ? LATE_NOTE : undefined,
    };
    changed = true;
  }
  return changed ? out : null;
}

async function closeAudits(date: string, cutoff: number) {
  let changed = 0;
  const rows = await db.select({ id: audits.id, finds: audits.finds, createdAt: audits.createdAt }).from(audits);
  for (const row of rows) {
    if (row.createdAt >= cutoff) continue;
    const before = (row.finds as Record<string, Finding> | undefined) || {};
    const next = closeLateFinds(row.finds, date);
    if (!next) continue;
    await db.update(audits).set({ finds: next }).where(eq(audits.id, row.id));
    for (const [n, f] of Object.entries(next)) {
      if ((before[n]?.status || 'Open') === f.status) continue;
      await logFindingEvent({
        auditId: row.id,
        auditSrc: 'p',
        itemN: Number(n),
        action: 'AUTO_CLOSE',
        actor: { role: 'system' },
        details: { status: f.status, closeNote: f.closeNote || null },
      });
    }
    changed++;
  }
  return changed;
}

async function closeDeptAudits(date: string, cutoff: number) {
  let changed = 0;
  const rows = await db.select({ id: deptAudits.id, finds: deptAudits.finds, createdAt: deptAudits.createdAt }).from(deptAudits);
  for (const row of rows) {
    if (row.createdAt >= cutoff) continue;
    const before = (row.finds as Record<string, Finding> | undefined) || {};
    const next = closeLateFinds(row.finds, date);
    if (!next) continue;
    await db.update(deptAudits).set({ finds: next }).where(eq(deptAudits.id, row.id));
    for (const [n, f] of Object.entries(next)) {
      if ((before[n]?.status || 'Open') === f.status) continue;
      await logFindingEvent({
        auditId: row.id,
        auditSrc: 'd',
        itemN: Number(n),
        action: 'AUTO_CLOSE',
        actor: { role: 'system' },
        details: { status: f.status, closeNote: f.closeNote || null },
      });
    }
    changed++;
  }
  return changed;
}

async function openSummary() {
  const p = await db.select({ area: audits.areaName, areaId: audits.areaId, finds: audits.finds }).from(audits);
  const d = await db.select({ unitName: deptAudits.unitName, unit: deptAudits.unit, finds: deptAudits.finds }).from(deptAudits);
  let total = 0;
  const areas = new Map<string, number>();
  const pics = new Set<string>();
  for (const row of [...p.map((r) => ({ name: r.area || r.areaId, finds: r.finds })), ...d.map((r) => ({ name: r.unitName || r.unit, finds: r.finds }))]) {
    for (const f of Object.values((row.finds as Record<string, Finding> | undefined) || {})) {
      if (!f || (f.status || 'Open') === 'Closed') continue;
      total++;
      areas.set(row.name, (areas.get(row.name) || 0) + 1);
      if (f.pic) pics.add(f.pic);
    }
  }
  return { total, areas, pics };
}

function hasNotifyChannel(settings: { webhook: string; emails: string }) {
  return Boolean(settings.webhook || (settings.emails && process.env.RESEND_API_KEY));
}

async function runReminders(schedule: AutoCloseSchedule) {
  const settings = normalizeNotifySettings(await getConfig('autoCloseNotify'));
  if (!hasNotifyChannel(settings)) return;
  const target = nextAutoCloseAt(schedule);
  const ms = target - Date.now();
  if (ms <= 0) return;
  const key = String(target);
  const label = `${autoCloseDayLabel(schedule.day)} ${schedule.time} WIB`;
  const summary = ms <= 24 * 3600_000 ? await openSummary() : null;
  const areaText = summary ? [...summary.areas.entries()].slice(0, 10).map(([a, c]) => `${a} (${c})`).join(', ') : '';
  const picText = summary ? [...summary.pics].slice(0, 10).join(', ') : '';
  const body = `Auto-close dijadwalkan ${label}. Temuan belum Closed: ${summary?.total ?? 0}.${areaText ? ` Area: ${areaText}.` : ''}${picText ? ` PIC: ${picText}.` : ''}`;

  if (ms <= 24 * 3600_000 && ms > 3600_000) {
    if ((await getConfig<string>('autoCloseReminder24')) !== key) {
      const sent = await sendNotification(`Reminder auto-close ${label}`, body, { kind: 'reminder24' });
      if (sent) await setConfig('autoCloseReminder24', key);
    }
  } else if (ms <= 3600_000) {
    if ((await getConfig<string>('autoCloseReminder1')) !== key) {
      const sent = await sendNotification(`Reminder 1 jam auto-close ${label}`, body, { kind: 'reminder1' });
      if (sent) await setConfig('autoCloseReminder1', key);
    }
  }
}

async function runAutoClose() {
  const schedule = normalizeAutoClose(await getConfig('autoCloseSchedule'));
  await runReminders(schedule);
  const { date, minutes, day } = wibClock();
  if (day !== schedule.day || minutes < autoCloseMinutes(schedule)) return;
  if ((await getConfig<string>(KEY)) === date) return;

  const cutoff = cutoffMs(date, schedule.time);
  const changed = (await closeAudits(date, cutoff)) + (await closeDeptAudits(date, cutoff));
  await setConfig(KEY, date);
  if (changed) {
    console.log(`[auto-close] ${changed} audit ditutup untuk ${date}`);
    await sendNotification(
      `Auto-close ${autoCloseDayLabel(schedule.day)} ${schedule.time} WIB`,
      `${changed} audit ditutup otomatis untuk ${date}. Temuan tanpa action plan dan bukti diberi keterangan "Tidak submit tepat waktu".`,
      { kind: 'auto-close', date, count: changed },
    );
  }
}

export function startAutoCloseScheduler() {
  if (process.env.NEXT_PHASE === 'phase-production-build' || process.env.npm_lifecycle_event === 'build') return;
  const g = globalThis as { __autoCloseStarted?: boolean };
  if (g.__autoCloseStarted) return;
  g.__autoCloseStarted = true;

  const tick = () => {
    void runAutoClose().catch((e) => console.error('[auto-close] gagal:', (e as Error).message));
  };
  tick();
  setInterval(tick, 60_000).unref?.();
}
