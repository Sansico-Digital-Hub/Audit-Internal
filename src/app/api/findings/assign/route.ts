import { NextResponse } from 'next/server';
import { eq, inArray } from 'drizzle-orm';
import { db } from '@/lib/db';
import { audits, deptAudits } from '@/lib/db/schema';
import { readSession } from '@/lib/auth';
import { MAX_BULK_ITEMS, uniqueBulkItems, type BulkItem } from '@/lib/bulk-items';
import { logFindingEvent } from '@/lib/trail';
import type { Finding } from '@/lib/types';

export async function POST(req: Request) {
  const s = await readSession();
  if (!s) return NextResponse.json({ error: 'Belum masuk.' }, { status: 401 });

  const body = await req.json().catch(() => ({}));
  const items: BulkItem[] = uniqueBulkItems(body?.items);
  if (!items.length) return NextResponse.json({ error: 'Tidak ada temuan yang dipilih.' }, { status: 400 });
  if (items.length > MAX_BULK_ITEMS) return NextResponse.json({ error: `Maksimal ${MAX_BULK_ITEMS} temuan per proses.` }, { status: 400 });

  const hasPic = typeof body?.pic === 'string';
  const hasDue = typeof body?.due === 'string';
  const pic = hasPic ? String(body.pic).trim().slice(0, 200) : undefined;
  const due = hasDue ? String(body.due).trim() : undefined;
  if (!hasPic && !hasDue) return NextResponse.json({ error: 'Isi PIC atau due date.' }, { status: 400 });
  if (due && !/^\d{4}-\d{2}-\d{2}$/.test(due)) return NextResponse.json({ error: 'Due date tidak valid.' }, { status: 400 });

  const pIds = [...new Set(items.filter((i) => i.src === 'p').map((i) => i.id))];
  const dIds = [...new Set(items.filter((i) => i.src === 'd').map((i) => i.id))];
  const pRows = pIds.length ? await db.select().from(audits).where(inArray(audits.id, pIds)) : [];
  const dRows = dIds.length ? await db.select().from(deptAudits).where(inArray(deptAudits.id, dIds)) : [];
  const pMap = new Map(pRows.map((r) => [r.id, r]));
  const dMap = new Map(dRows.map((r) => [r.id, r]));
  const nextP = new Map<string, Record<string, Finding>>();
  const nextD = new Map<string, Record<string, Finding>>();
  const actor = s;

  function apply(
    row: { id: string },
    findsIn: unknown,
    itemsForRow: BulkItem[],
    scope: string | null,
    makeNext: (id: string, finds: Record<string, Finding>) => void,
  ) {
    if (actor.role === 'prod' && scope !== actor.area) return { forbidden: 'scope' as const };
    const finds = { ...(findsIn as Record<string, Finding>) };
    for (const item of itemsForRow) {
      const f = finds[String(item.n)];
      if (!f) return { missing: true };
      finds[String(item.n)] = {
        ...f,
        ...(hasPic ? { pic } : {}),
        ...(hasDue ? { due } : {}),
      };
    }
    makeNext(row.id, finds);
    return {};
  }

  for (const id of pIds) {
    const row = pMap.get(id);
    if (!row) return NextResponse.json({ error: 'Audit tidak ditemukan.' }, { status: 404 });
    const result = apply(row, row.finds, items.filter((i) => i.src === 'p' && i.id === id), row.areaId, (key, finds) => nextP.set(key, finds));
    if (result.forbidden) return NextResponse.json({ error: 'Di luar area Anda.' }, { status: 403 });
    if (result.missing) return NextResponse.json({ error: 'Temuan tidak ditemukan.' }, { status: 404 });
  }
  for (const id of dIds) {
    const row = dMap.get(id);
    if (!row) return NextResponse.json({ error: 'Audit tidak ditemukan.' }, { status: 404 });
    const result = apply(row, row.finds, items.filter((i) => i.src === 'd' && i.id === id), row.unit, (key, finds) => nextD.set(key, finds));
    if (result.forbidden) return NextResponse.json({ error: 'Di luar unit Anda.' }, { status: 403 });
    if (result.missing) return NextResponse.json({ error: 'Temuan tidak ditemukan.' }, { status: 404 });
  }

  await db.transaction(async (tx) => {
    for (const [id, finds] of nextP) {
      await tx.update(audits).set({ finds }).where(eq(audits.id, id));
    }
    for (const [id, finds] of nextD) {
      await tx.update(deptAudits).set({ finds }).where(eq(deptAudits.id, id));
    }
  });

  const fields = [...(hasPic ? ['pic'] : []), ...(hasDue ? ['due'] : [])];
  for (const item of items) {
    await logFindingEvent({
      auditId: item.id,
      auditSrc: item.src,
      itemN: item.n,
      action: 'ASSIGN',
      actor: { role: s.role, area: s.area },
      details: { fields, ...(hasPic ? { pic } : {}), ...(hasDue ? { due } : {}) },
    });
  }

  return NextResponse.json({ ok: true, updated: items.length });
}
