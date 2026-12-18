import { db } from './db';
import { findingEvents } from './db/schema';

export interface TrailActor {
  role: string;
  area?: string | null;
}

export function changedFields(before: unknown, after: unknown) {
  const a = (before && typeof before === 'object' ? before : {}) as Record<string, unknown>;
  const b = (after && typeof after === 'object' ? after : {}) as Record<string, unknown>;
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(
    (key) => JSON.stringify(a[key] ?? null) !== JSON.stringify(b[key] ?? null),
  );
}

export function actionForChange(fields: string[], beforeStatus: string | undefined, afterStatus: string | undefined) {
  if (fields.includes('status')) {
    if (afterStatus === 'Closed') {
      if (beforeStatus === 'Closed') return 'UPDATE';
      if (beforeStatus === 'Menunggu Verifikasi') return 'VERIFY';
      return 'CLOSE';
    }
    if (afterStatus === 'Menunggu Verifikasi') return 'SUBMIT_VERIFY';
    if (beforeStatus === 'Closed') return 'REOPEN';
    return 'STATUS';
  }
  if (fields.includes('photos') || fields.includes('donePhotos')) return 'PHOTO';
  return 'UPDATE';
}

export async function logFindingEvent(input: {
  auditId: string;
  auditSrc: 'p' | 'd';
  itemN: number;
  action: string;
  actor: TrailActor;
  details?: Record<string, unknown>;
}) {
  try {
    await db.insert(findingEvents).values({
      auditId: input.auditId,
      auditSrc: input.auditSrc,
      itemN: input.itemN,
      action: input.action,
      actorRole: input.actor.role,
      actorArea: input.actor.area ?? null,
      details: input.details ?? {},
      createdAt: Date.now(),
    });
  } catch (e) {
    console.error('[trail] gagal mencatat:', (e as Error).message);
  }
}
