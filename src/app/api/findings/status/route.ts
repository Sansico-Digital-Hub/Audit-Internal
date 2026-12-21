import { NextResponse } from 'next/server';
import { eq, inArray } from 'drizzle-orm';
import { db } from '@/lib/db';
import { audits, deptAudits } from '@/lib/db/schema';
import { readSession } from '@/lib/auth';
import { wibDate } from '@/lib/wib';
import { MAX_BULK_ITEMS, uniqueBulkItems, type BulkItem } from '@/lib/bulk-items';
import { logFindingEvent } from '@/lib/trail';
import { sendNotification } from '@/lib/notify';
import type { Finding } from '@/lib/types';

type Item = BulkItem;
type Status = 'Open' | 'Closed' | 'Menunggu Verifikasi';

export async function POST(req: Request) {
  const s = await readSession();
  if (!s) return NextResponse.json({ error: 'Belum masuk.' }, { status: 401 });

  const body = await req.json().catch(() => ({}));
  const status: Status | null =
    body?.status === 'Closed' ? 'Closed' : body?.status === 'Open' ? 'Open' : body?.status === 'Menunggu Verifikasi' ? 'Menunggu Verifikasi' : null;
  const items = uniqueBulkItems(body?.items);
  if (!status) return NextResponse.json({ error: 'Status tidak valid.' }, { status: 400 });
  if (!items.length) return NextResponse.json({ error: 'Tidak ada temuan yang dipilih.' }, { status: 400 });
  if (items.length > MAX_BULK_ITEMS) return NextResponse.json({ error: `Maksimal ${MAX_BULK_ITEMS} temuan per proses.` }, { status: 400 });
  const actor = s;
  const nextStatus: Status = status;
  if (actor.role === 'prod' && nextStatus === 'Closed') {
    return NextResponse.json({ error: 'Final Closed hanya dapat diverifikasi auditor/admin.' }, { status: 403 });
  }

  const pIds = [...new Set(items.filter((i) => i.src === 'p').map((i) => i.id))];
  const dIds = [...new Set(items.filter((i) => i.src === 'd').map((i) => i.id))];
  const pRows = pIds.length ? await db.select().from(audits).where(inArray(audits.id, pIds)) : [];
  const dRows = dIds.length ? await db.select().from(deptAudits).where(inArray(deptAudits.id, dIds)) : [];
  const pMap = new Map(pRows.map((r) => [r.id, r]));
  const dMap = new Map(dRows.map((r) => [r.id, r]));
  const nextP = new Map<string, Record<string, Finding>>();
  const nextD = new Map<string, Record<string, Finding>>();
  const today = wibDate();
  let missingEvidence = 0;
  let missingRootCause = 0;

  function apply(row: { id: string }, findsIn: unknown, itemsForRow: Item[], scope: string | null, makeNext: (id: string, finds: Record<string, Finding>) => void) {
    if (actor.role === 'prod' && scope !== actor.area) return { forbidden: 'scope' as const };
    const finds = { ...(findsIn as Record<string, Finding>) };
    for (const item of itemsForRow) {
      const f = finds[String(item.n)];
      if (!f) return { missing: true };
      if ((f.status || 'Open') === nextStatus) continue;
      if (actor.role === 'prod' && nextStatus === 'Open' && (f.status || 'Open') === 'Closed') return { forbidden: 'reopen' as const };
      if (nextStatus === 'Closed' && (f.status || 'Open') !== 'Menunggu Verifikasi') return { verifyFirst: true };
      if (nextStatus === 'Closed' || nextStatus === 'Menunggu Verifikasi') {
        if (!(f.rootCause || '').trim()) missingRootCause++;
        if (!(f.donePhotos || []).length) missingEvidence++;
      }
      finds[String(item.n)] = {
        ...f,
        status: nextStatus,
        closedAt: nextStatus === 'Closed' ? today : '',
        closeType: nextStatus === 'Closed' ? 'verified' : undefined,
        closeNote: undefined,
      };
    }
    makeNext(row.id, finds);
    return {};
  }

  for (const id of pIds) {
    const row = pMap.get(id);
    if (!row) return NextResponse.json({ error: 'Audit tidak ditemukan.' }, { status: 404 });
    const result = apply(row, row.finds, items.filter((i) => i.src === 'p' && i.id === id), row.areaId, (key, finds) => nextP.set(key, finds));
    if (result.forbidden) return NextResponse.json({ error: result.forbidden === 'scope' ? 'Di luar area Anda.' : 'Hanya auditor/admin yang dapat membuka kembali temuan Closed.' }, { status: 403 });
    if (result.verifyFirst) return NextResponse.json({ error: 'Hanya temuan berstatus Menunggu Verifikasi yang dapat diverifikasi.' }, { status: 400 });
    if (result.missing) return NextResponse.json({ error: 'Temuan tidak ditemukan.' }, { status: 404 });
  }
  for (const id of dIds) {
    const row = dMap.get(id);
    if (!row) return NextResponse.json({ error: 'Audit tidak ditemukan.' }, { status: 404 });
    const result = apply(row, row.finds, items.filter((i) => i.src === 'd' && i.id === id), row.unit, (key, finds) => nextD.set(key, finds));
    if (result.forbidden) return NextResponse.json({ error: result.forbidden === 'scope' ? 'Di luar unit Anda.' : 'Hanya auditor/admin yang dapat membuka kembali temuan Closed.' }, { status: 403 });
    if (result.verifyFirst) return NextResponse.json({ error: 'Hanya temuan berstatus Menunggu Verifikasi yang dapat diverifikasi.' }, { status: 400 });
    if (result.missing) return NextResponse.json({ error: 'Temuan tidak ditemukan.' }, { status: 404 });
  }

  if (missingRootCause) {
    return NextResponse.json({ error: `${missingRootCause} temuan belum diisi root cause.` }, { status: 400 });
  }
  if (missingEvidence) {
    return NextResponse.json(
      { error: `${missingEvidence} temuan belum punya bukti action plan.` },
      { status: 400 },
    );
  }

  await db.transaction(async (tx) => {
    for (const [id, finds] of nextP) {
      await tx.update(audits).set({ finds }).where(eq(audits.id, id));
    }
    for (const [id, finds] of nextD) {
      await tx.update(deptAudits).set({ finds }).where(eq(deptAudits.id, id));
    }
  });

  const action = nextStatus === 'Closed' ? 'BULK_CLOSE' : nextStatus === 'Menunggu Verifikasi' ? 'BULK_SUBMIT' : 'BULK_REOPEN';
  for (const item of items) {
    await logFindingEvent({
      auditId: item.id,
      auditSrc: item.src,
      itemN: item.n,
      action,
      actor: { role: actor.role, area: actor.area },
      details: { status: nextStatus, count: items.length },
    });
  }

  const subject =
    nextStatus === 'Open'
      ? 'Temuan dibuka kembali'
      : nextStatus === 'Menunggu Verifikasi'
        ? 'Temuan menunggu verifikasi'
        : 'Temuan ditutup';
  const message =
    nextStatus === 'Open'
      ? `${items.length} temuan dibuka kembali oleh ${actor.role}.`
      : nextStatus === 'Menunggu Verifikasi'
        ? `${items.length} temuan diajukan untuk verifikasi oleh ${actor.role}.`
        : `${items.length} temuan ditutup oleh ${actor.role}.`;
  await sendNotification(subject, message, {
    kind: nextStatus === 'Open' ? 'reopen' : nextStatus === 'Menunggu Verifikasi' ? 'submit-verify' : 'close',
    count: items.length,
  }).catch(() => false);

  return NextResponse.json({ ok: true, updated: items.length });
}
