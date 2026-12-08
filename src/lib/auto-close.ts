import { eq } from 'drizzle-orm';
import { db } from './db';
import { audits, deptAudits } from './db/schema';
import { getConfig, setConfig } from './config-store';
import type { Finding } from './types';

const KEY = 'autoCloseDate';
const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;
const CUTOFF_MINUTES = 16 * 60;
const LATE_NOTE = 'Tidak submit tepat waktu';

function wibClock(now = Date.now()) {
  const d = new Date(now + WIB_OFFSET_MS);
  return { date: d.toISOString().slice(0, 10), minutes: d.getUTCHours() * 60 + d.getUTCMinutes() };
}

function cutoffMs(date: string) {
  const [y, m, d] = date.split('-').map(Number);
  return Date.UTC(y, m - 1, d, 9, 0, 0); // 16:00 WIB = 09:00 UTC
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
    const next = closeLateFinds(row.finds, date);
    if (!next) continue;
    await db.update(audits).set({ finds: next }).where(eq(audits.id, row.id));
    changed++;
  }
  return changed;
}

async function closeDeptAudits(date: string, cutoff: number) {
  let changed = 0;
  const rows = await db.select({ id: deptAudits.id, finds: deptAudits.finds, createdAt: deptAudits.createdAt }).from(deptAudits);
  for (const row of rows) {
    if (row.createdAt >= cutoff) continue;
    const next = closeLateFinds(row.finds, date);
    if (!next) continue;
    await db.update(deptAudits).set({ finds: next }).where(eq(deptAudits.id, row.id));
    changed++;
  }
  return changed;
}

async function runAutoClose() {
  const { date, minutes } = wibClock();
  if (minutes < CUTOFF_MINUTES) return;
  if ((await getConfig<string>(KEY)) === date) return;

  const changed = (await closeAudits(date, cutoffMs(date))) + (await closeDeptAudits(date, cutoffMs(date)));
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
