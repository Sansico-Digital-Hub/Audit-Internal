import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { deptAudits, photos } from '@/lib/db/schema';
import { readSession } from '@/lib/auth';
import { rootCauseMap } from '@/lib/findings';
import { actionForChange, changedFields, logFindingEvent } from '@/lib/trail';
import { sendNotification } from '@/lib/notify';
import type { Finding } from '@/lib/types';

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const s = await readSession();
  if (!s) return NextResponse.json({ error: 'Belum masuk.' }, { status: 401 });
  const { id } = await params;
  const b = await req.json().catch(() => ({}));
  const rows = await db.select().from(deptAudits).where(eq(deptAudits.id, id)).limit(1);
  if (!rows.length) return NextResponse.json({ error: 'Tidak ditemukan.' }, { status: 404 });
  const cur = rows[0];
  if (s.role === 'prod' && cur.unit !== s.area) {
    return NextResponse.json({ error: 'Di luar unit Anda.' }, { status: 403 });
  }
  if (s.role === 'prod' && b?.fields && Object.keys(b.fields as object).length) {
    return NextResponse.json({ error: 'Produksi hanya dapat mengubah action plan.' }, { status: 403 });
  }
  if (s.role === 'prod' && b?.patch && typeof b.patch === 'object' && 'photos' in b.patch) {
    return NextResponse.json({ error: 'Foto temuan hanya dapat diunggah auditor/admin.' }, { status: 403 });
  }
  if (s.role === 'prod' && b?.patch && typeof b.patch === 'object' && 'donePhotos' in b.patch) {
    const f = (cur.finds as Record<string, { status?: string } | undefined>)[String(b.n)];
    if ((f?.status || 'Open') === 'Closed') {
      return NextResponse.json({ error: 'Temuan sudah Closed. Foto bukti tidak dapat ditambah lagi.' }, { status: 403 });
    }
  }
  if (s.role === 'prod' && b?.n != null && b?.patch && typeof b.patch === 'object' && 'status' in b.patch) {
    const f = (cur.finds as Record<string, { status?: string } | undefined>)[String(b.n)];
    if ((f?.status || 'Open') === 'Closed' && String((b.patch as { status?: unknown }).status) !== 'Closed') {
      return NextResponse.json({ error: 'Hanya auditor/admin yang dapat membuka kembali temuan yang sudah Closed.' }, { status: 403 });
    }
  }

  const set: Record<string, unknown> = {};
  if (b?.fields && typeof b.fields === 'object') {
    const f = b.fields as Record<string, unknown>;
    if (f.date != null) set.date = String(f.date);
    if (f.unit != null) set.unit = String(f.unit);
    if (f.unitName != null) set.unitName = String(f.unitName);
    if (f.dept != null) set.dept = String(f.dept);
    if (f.auditor != null) set.auditor = String(f.auditor);
    if (f.auditee != null) set.auditee = String(f.auditee);
    if (f.ans != null) set.ans = f.ans;
    if (f.score != null) set.score = f.score;
    if (f.finds != null && typeof f.finds === 'object') set.finds = f.finds;
  }
  if (b?.n != null && b?.patch) {
    const finds = { ...((cur.finds as Record<string, unknown>) || {}) };
    finds[b.n] = { ...((finds[b.n] as object) || {}), ...b.patch };
    set.finds = finds;
  }
  if (set.finds) set.rootCause = rootCauseMap(set.finds);
  if (!Object.keys(set).length) return NextResponse.json({ ok: true, changed: 0 });

  const beforeFinds = (cur.finds as Record<string, Finding> | undefined) || {};
  const afterFinds = set.finds as Record<string, Finding> | undefined;
  const changes: { n: number; action: string; details: Record<string, unknown>; after: Finding; before: Finding | undefined }[] = [];
  if (afterFinds) {
    for (const [n, after] of Object.entries(afterFinds)) {
      const before = beforeFinds[n];
      const fields = changedFields(before, after);
      if (!fields.length) continue;
      changes.push({
        n: Number(n),
        action: actionForChange(fields, before?.status, after?.status),
        details: { fields, status: after?.status },
        after,
        before,
      });
    }
  }
  const rootChanged = changes.some((c) => Array.isArray(c.details.fields) && (c.details.fields as string[]).includes('rootCause'));
  if (s.role !== 'prod' && rootChanged) {
    return NextResponse.json({ error: 'Root cause hanya dapat diisi oleh produksi.' }, { status: 403 });
  }
  for (const change of changes) {
    const nextStatus = change.after.status || 'Open';
    if (change.before?.status === nextStatus) continue;
    if (nextStatus === 'Closed') {
      if (change.before?.status === 'Menunggu Verifikasi') change.after.closeType = 'verified';
    } else {
      change.after.closeType = undefined;
    }
    if (nextStatus === 'Closed' || nextStatus === 'Menunggu Verifikasi') {
      if (nextStatus === 'Closed' && change.before?.status !== 'Menunggu Verifikasi') {
        return NextResponse.json({ error: 'Temuan harus diajukan untuk verifikasi sebelum final Closed.' }, { status: 400 });
      }
      if (s.role === 'prod' && nextStatus === 'Closed') {
        return NextResponse.json({ error: 'Final Closed hanya dapat diverifikasi auditor/admin.' }, { status: 403 });
      }
      if (!(change.after.rootCause || '').trim()) {
        return NextResponse.json({ error: 'Root cause wajib diisi sebelum diajukan atau ditutup.' }, { status: 400 });
      }
      if (!(change.after.donePhotos || []).length) {
        return NextResponse.json({ error: 'Bukti action plan wajib ada sebelum diajukan atau ditutup.' }, { status: 400 });
      }
    }
  }

  await db.update(deptAudits).set(set).where(eq(deptAudits.id, id));
  for (const change of changes) {
    await logFindingEvent({
      auditId: id,
      auditSrc: 'd',
      itemN: change.n,
      action: change.action,
      actor: { role: s.role, area: s.area },
      details: change.details,
    });
  }
  const reopened = changes.filter((c) => c.action === 'REOPEN');
  if (reopened.length) {
    await sendNotification(
      'Temuan dibuka kembali',
      `${reopened.length} temuan pada ${cur.unitName || cur.unit} dibuka kembali oleh ${s.role}.`,
      { kind: 'reopen', auditId: id, items: reopened.map((c) => c.n) },
    ).catch(() => false);
  }
  const submitted = changes.filter((c) => c.action === 'SUBMIT_VERIFY');
  if (submitted.length) {
    await sendNotification(
      'Temuan menunggu verifikasi',
      `${submitted.length} temuan pada ${cur.unitName || cur.unit} diajukan untuk verifikasi.`,
      { kind: 'submit-verify', auditId: id, items: submitted.map((c) => c.n) },
    ).catch(() => false);
  }
  return NextResponse.json({ ok: true });
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const s = await readSession();
  if (!s || s.role !== 'admin') return NextResponse.json({ error: 'Hanya admin.' }, { status: 403 });
  const { id } = await params;
  await db.delete(photos).where(eq(photos.auditId, id));
  await db.delete(deptAudits).where(eq(deptAudits.id, id));
  return NextResponse.json({ ok: true });
}
