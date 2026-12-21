import { eq } from 'drizzle-orm';
import { db } from './db';
import { audits, deptAudits } from './db/schema';
import { getConfig, setConfig } from './config-store';
import type { Finding } from './types';
import { wibClock } from './wib';
import { autoCloseMinutes, normalizeAutoClose } from './auto-close-schedule';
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

async function runAutoClose() {
  const schedule = normalizeAutoClose(await getConfig('autoCloseSchedule'));
  const { date, minutes, day } = wibClock();
  if (day !== schedule.day || minutes < autoCloseMinutes(schedule)) return;
  if ((await getConfig<string>(KEY)) === date) return;

  const cutoff = cutoffMs(date, schedule.time);
  const changed = (await closeAudits(date, cutoff)) + (await closeDeptAudits(date, cutoff));
  await setConfig(KEY, date);
  if (changed) console.log(`[auto-close] ${changed} audit ditutup untuk ${date}`);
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
