import { NextResponse } from 'next/server';
import { and, desc, eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { audits, deptAudits, findingEvents } from '@/lib/db/schema';
import { readSession } from '@/lib/auth';

export async function GET(req: Request) {
  const s = await readSession();
  if (!s) return NextResponse.json({ error: 'Belum masuk.' }, { status: 401 });
  const url = new URL(req.url);
  const src = url.searchParams.get('src') === 'd' ? 'd' : 'p';
  const id = url.searchParams.get('id') || '';
  if (!id) return NextResponse.json({ error: 'ID audit wajib.' }, { status: 400 });

  if (s.role === 'prod') {
    const rows =
      src === 'd'
        ? await db.select({ scope: deptAudits.unit }).from(deptAudits).where(eq(deptAudits.id, id)).limit(1)
        : await db.select({ scope: audits.areaId }).from(audits).where(eq(audits.id, id)).limit(1);
    if (!rows.length || rows[0].scope !== s.area) {
      return NextResponse.json({ error: 'Di luar area/unit Anda.' }, { status: 403 });
    }
  }

  const events = await db
    .select()
    .from(findingEvents)
    .where(and(eq(findingEvents.auditId, id), eq(findingEvents.auditSrc, src)))
    .orderBy(desc(findingEvents.createdAt))
    .limit(500);

  return NextResponse.json({ events }, { headers: { 'Cache-Control': 'no-store' } });
}
