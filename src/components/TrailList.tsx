'use client';

import useSWR from 'swr';
import { useApp } from './ctx';
import { ROLE_LABEL } from '@/lib/constants';

interface TrailEvent {
  id: number;
  auditId: string;
  auditSrc: string;
  itemN: number;
  action: string;
  actorRole: string;
  actorArea: string | null;
  details: Record<string, unknown>;
  createdAt: number;
}

const fetcher = (url: string) => fetch(url, { cache: 'no-store' }).then((r) => r.json());
const ACTION_LABEL: Record<string, string> = {
  CLOSE: 'Ditutup',
  REOPEN: 'Dibuka kembali',
  STATUS: 'Status diubah',
  UPDATE: 'Diubah',
  PHOTO: 'Foto diubah',
  AUTO_CLOSE: 'Ditutup otomatis',
  BULK_CLOSE: 'Ditutup (massal)',
  BULK_REOPEN: 'Dibuka kembali (massal)',
  BULK_SUBMIT: 'Diajukan verifikasi (massal)',
  SUBMIT_VERIFY: 'Diajukan verifikasi',
  VERIFY: 'Diverifikasi',
  ASSIGN: 'PIC / due date diubah',
};
const FIELD_LABEL: Record<string, string> = {
  status: 'status',
  plan: 'action plan',
  rootCause: 'root cause',
  pic: 'PIC',
  due: 'due date',
  photos: 'foto temuan',
  donePhotos: 'bukti action plan',
  finding: 'temuan',
  closeNote: 'keterangan',
  closedAt: 'tanggal close',
};

function detailText(e: TrailEvent) {
  if (typeof e.details?.closeNote === 'string' && e.details.closeNote) return `Keterangan: ${e.details.closeNote}`;
  const fields = Array.isArray(e.details?.fields) ? (e.details.fields as string[]) : [];
  if (fields.length) return `Field: ${fields.map((f) => FIELD_LABEL[f] || f).join(', ')}`;
  if (typeof e.details?.status === 'string') return `Status: ${e.details.status}`;
  return '';
}

export function TrailList({ src, auditId, itemN }: { src: 'p' | 'd'; auditId: string; itemN: number }) {
  const { areas, catalog } = useApp();
  const { data } = useSWR<{ events: TrailEvent[] }>(
    `/api/trail?src=${src}&id=${encodeURIComponent(auditId)}`,
    fetcher,
    { revalidateOnFocus: false },
  );
  const events = (data?.events || []).filter((e) => e.itemN === itemN);

  const actor = (e: TrailEvent) => {
    if (e.actorRole === 'system') return 'Sistem';
    const base = ROLE_LABEL[e.actorRole] || e.actorRole;
    if (e.actorRole === 'prod' && e.actorArea) {
      const area = areas.find((a) => a.id === e.actorArea)?.name || catalog.units.find((u) => u.id === e.actorArea)?.name || e.actorArea;
      return `${base} · ${area}`;
    }
    return base;
  };

  return (
    <div className="trail">
      <b>Jejak perubahan</b>
      {!data ? (
        <div className="muted">Memuat jejak…</div>
      ) : events.length ? (
        <ul>
          {events.slice(0, 20).map((e) => (
            <li key={e.id}>
              <b>{ACTION_LABEL[e.action] || e.action}</b> — {actor(e)}
              {detailText(e) ? ` · ${detailText(e)}` : ''}
              <span className="muted"> · {new Date(e.createdAt).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })}</span>
            </li>
          ))}
        </ul>
      ) : (
        <div className="muted">Belum ada perubahan tercatat.</div>
      )}
    </div>
  );
}
