'use client';

import { useState } from 'react';
import Image from 'next/image';
import { useRouter } from 'next/navigation';
import { useApp } from './ctx';
import { IconAlert } from './icons';
import { DeadlineCountdown } from './DeadlineCountdown';
import type { Filters } from './useFilters';
import { MAXPH_ACTION, STATUSES } from '@/lib/constants';
import { api, compress, download } from '@/lib/client';
import { XLSX_MIME, xlsxFinds, type FindingExportRow } from '@/lib/excel';
import { dateLabel, today } from '@/lib/format';
import { autoCloseDayLabel } from '@/lib/auto-close-schedule';
import { wibDate } from '@/lib/wib';
import { nl, unitById } from '@/lib/scoring';
import type { Audit, DeptAudit, Finding } from '@/lib/types';

interface Row {
  src: 'p' | 'd';
  aid: string;
  n: number;
  t: string;
  area: string;
  areaId: string;
  date: string;
  createdAt: number;
  f: Finding;
}

export default function Findings({
  audits,
  daudits,
  filters,
  reload,
}: {
  audits: Audit[];
  daudits: DeptAudit[];
  filters: Filters;
  reload: () => void;
}) {
  const { catalog, session, areas, toast, openPhoto, autoClose } = useApp();
  const router = useRouter();
  const role = session?.role;
  const isDept = /^d/.test(session?.area || '');
  const [busy, setBusy] = useState(false);
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [confirmPhoto, setConfirmPhoto] = useState<{ x: Row; key: 'photos' | 'donePhotos'; id: string } | null>(null);
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [q, setQ] = useState('');
  const [evidence, setEvidence] = useState('all');
  const [bulkPic, setBulkPic] = useState('');
  const [bulkDue, setBulkDue] = useState('');
  const [rootCauseDrafts, setRootCauseDrafts] = useState<Record<string, string>>({});
  const [bulkConfirm, setBulkConfirm] = useState<{ status: 'Closed' | 'Open' | 'Menunggu Verifikasi'; items: Row[] } | null>(null);

  const resolveArea = (id: string) => areas.find((a) => a.id === id)?.name || id;
  const VA = role === 'prod' ? audits.filter((a) => a.areaId === session?.area) : audits;
  const VD = role === 'prod' ? daudits.filter((a) => a.unit === session?.area) : daudits;

  const out: Row[] = [];
  VA.forEach((a) =>
    Object.entries(a.finds || {}).forEach(([n, f]) => {
      const it = catalog.items.find((i) => i.n === +n);
      out.push({ src: 'p', aid: a.id, n: +n, t: it ? it.t : '', area: a.areaName || resolveArea(a.areaId), areaId: a.areaId, date: a.date, createdAt: a.createdAt, f });
    }),
  );
  VD.forEach((a) => {
    const u = unitById(a.unit);
    Object.entries(a.finds || {}).forEach(([n, f]) => {
      const it = u?.items.find((i) => i.n === +n);
      out.push({ src: 'd', aid: a.id, n: +n, t: it ? it.t : '', area: a.unitName || u?.name || a.unit, areaId: a.unit, date: a.date, createdAt: a.createdAt, f });
    });
  });
  // Default: temuan terbaru di atas (tanggal audit, lalu waktu simpan).
  let list = out.sort(
    (x, y) =>
      y.date.localeCompare(x.date) ||
      (y.createdAt || 0) - (x.createdAt || 0) ||
      (x.f.due || '9999').localeCompare(y.f.due || '9999'),
  );

  const t = today();
  if (filters.fstatus === 'open') list = list.filter((x) => (x.f.status || 'Open') !== 'Closed');
  else if (filters.fstatus === 'verify') list = list.filter((x) => x.f.status === 'Menunggu Verifikasi');
  else if (filters.fstatus === 'overdue') list = list.filter((x) => (x.f.status || 'Open') !== 'Closed' && x.f.due && x.f.due < t);
  else if (filters.fstatus === 'closed') list = list.filter((x) => x.f.status === 'Closed');
  if (filters.farea !== 'all') list = list.filter((x) => x.areaId === filters.farea);
  if (filters.from) list = list.filter((x) => x.date >= filters.from);
  if (filters.to) list = list.filter((x) => x.date <= filters.to);
  const query = q.trim().toLowerCase();
  if (query) {
    list = list.filter((x) =>
      [x.area, x.t, x.f.finding, x.f.rootCause, x.f.plan, x.f.pic, x.f.due, x.f.status, x.f.closeNote].some((v) =>
        String(v || '').toLowerCase().includes(query),
      ),
    );
  }
  if (evidence === 'yes') list = list.filter((x) => (x.f.donePhotos || []).length > 0);
  else if (evidence === 'no') list = list.filter((x) => !(x.f.donePhotos || []).length);

  const rowKey = (x: Row) => `${x.src}:${x.aid}:${x.n}`;
  const rootCauseValue = (x: Row) => (rootCauseDrafts[rowKey(x)] ?? x.f.rootCause ?? '').trim();
  const selectedRows = list.filter((x) => selected.has(rowKey(x)));
  const submitMissingRoot = selectedRows.some((x) => {
    const cur = x.f.status || 'Open';
    return cur !== 'Closed' && cur !== 'Menunggu Verifikasi' && !rootCauseValue(x);
  });
  const verifyMissingRoot = selectedRows.some((x) => x.f.status === 'Menunggu Verifikasi' && !rootCauseValue(x));
  const setFilter = (patch: Partial<Omit<Filters, 'set'>>) => {
    setSelected(new Set());
    filters.set(patch);
  };

  const areaOpts: [string, string][] = [];
  if (role === 'prod') {
    if (isDept) catalog.units.filter((u) => u.id === session?.area).forEach((u) => areaOpts.push([u.id, u.name]));
    else areas.filter((a) => a.id === session?.area).forEach((a) => areaOpts.push([a.id, a.name]));
  } else {
    areas.forEach((a) => areaOpts.push([a.id, a.name]));
    catalog.units.forEach((u) => areaOpts.push([u.id, u.dept + ' · ' + u.name]));
  }

  const scopeName = role === 'prod' ? (isDept ? unitById(session?.area || '')?.name || '' : resolveArea(session?.area || '')) : '';

  async function patch(x: Row, patchObj: Record<string, unknown>) {
    setBusy(true);
    try {
      await api(`/api/${x.src === 'd' ? 'daudits' : 'audits'}/${x.aid}`, {
        method: 'PATCH',
        body: JSON.stringify({ n: String(x.n), patch: patchObj }),
      });
      toast('Tersimpan');
      reload();
    } catch (e) {
      toast(e instanceof Error && e.message ? e.message : 'Gagal menyimpan perubahan.');
    }
    setBusy(false);
  }

  async function removePhoto(x: Row, key: 'photos' | 'donePhotos', id: string) {
    if ((x.f.status || 'Open') === 'Closed') {
      toast('Temuan sudah Closed. Foto tidak dapat dihapus/diganti.');
      return;
    }
    const ids = (x.f[key] || []).filter((p) => p !== id);
    setBusy(true);
    try {
      await api(`/api/${x.src === 'd' ? 'daudits' : 'audits'}/${x.aid}`, {
        method: 'PATCH',
        body: JSON.stringify({ n: String(x.n), patch: { [key]: ids } }),
      });
      await api(`/api/photos/${encodeURIComponent(id)}`, { method: 'DELETE' });
      toast('Foto dihapus');
    } catch {
      toast('Gagal menghapus foto.');
    }
    setBusy(false);
    reload();
  }

  async function addPhotos(x: Row, key: 'photos' | 'donePhotos', files: FileList | null) {
    if (!files) return;
    const ids = [...(x.f[key] || [])];
    let saved = 0;
    setBusy(true);
    for (const file of Array.from(files)) {
      if (ids.length >= MAXPH_ACTION) {
        toast('Maksimal ' + MAXPH_ACTION + ' foto per temuan.');
        break;
      }
      try {
        toast('Mengunggah foto…');
        const data = await compress(file);
        const r = await api<{ id: string }>('/api/photos', {
          method: 'POST',
          body: JSON.stringify({ auditId: x.aid, auditSrc: x.src, n: x.n, kind: key, data }),
        });
        ids.push(r.id);
        await api(`/api/${x.src === 'd' ? 'daudits' : 'audits'}/${x.aid}`, {
          method: 'PATCH',
          body: JSON.stringify({ n: String(x.n), patch: { [key]: ids } }),
        });
        saved++;
      } catch {
        toast('Foto gagal diunggah.');
      }
    }
    toast(saved ? 'Foto tersimpan' : 'Tidak ada foto yang tersimpan.');
    setBusy(false);
    reload();
  }

  function toggleSelected(x: Row) {
    const key = rowKey(x);
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function openBulk(status: 'Closed' | 'Open' | 'Menunggu Verifikasi') {
    const targets = selectedRows.filter((x) => {
      const cur = x.f.status || 'Open';
      if (status === 'Closed') return cur === 'Menunggu Verifikasi';
      if (status === 'Open') return cur === 'Closed';
      return cur !== 'Closed' && cur !== status;
    });
    if (!targets.length) {
      toast(
        status === 'Open'
          ? 'Tidak ada temuan Closed yang dipilih.'
          : status === 'Closed'
            ? 'Tidak ada temuan berstatus Menunggu Verifikasi yang dipilih.'
            : 'Tidak ada temuan yang bisa diajukan untuk verifikasi.',
      );
      return;
    }
    if (status === 'Open' && role === 'prod') {
      toast('Hanya auditor/admin yang dapat membuka kembali temuan Closed.');
      return;
    }
    if (status === 'Closed' && role === 'prod') {
      toast('Final Closed hanya dapat diverifikasi auditor/admin.');
      return;
    }
    if (status === 'Closed' || status === 'Menunggu Verifikasi') {
      const unsaved = targets.filter((x) => {
        const draft = rootCauseDrafts[rowKey(x)];
        return draft !== undefined && draft.trim() !== (x.f.rootCause || '').trim();
      });
      if (unsaved.length) {
        toast('Simpan root cause dulu (klik di luar kolom) sebelum melanjutkan.');
        return;
      }
      const missingRoot = targets.filter((x) => !(x.f.rootCause || '').trim()).length;
      if (missingRoot) {
        toast(`${missingRoot} temuan belum diisi root cause.`);
        return;
      }
      const missing = targets.filter((x) => !(x.f.donePhotos || []).length).length;
      if (missing) {
        toast(`${missing} temuan belum punya bukti action plan.`);
        return;
      }
    }
    setBulkConfirm({ status, items: targets });
  }

  async function applyBulk() {
    if (!bulkConfirm) return;
    const target = bulkConfirm;
    setBulkConfirm(null);
    setBusy(true);
    try {
      await api('/api/findings/status', {
        method: 'POST',
        body: JSON.stringify({
          status: target.status,
          items: target.items.map((x) => ({ src: x.src, id: x.aid, n: x.n })),
        }),
      });
      toast(
        target.status === 'Closed'
          ? `${target.items.length} temuan ditutup`
          : target.status === 'Menunggu Verifikasi'
            ? `${target.items.length} temuan diajukan untuk verifikasi`
            : `${target.items.length} temuan dibuka kembali`,
      );
      setSelected(new Set());
      reload();
    } catch (e) {
      toast(e instanceof Error && e.message ? e.message : 'Gagal mengubah status temuan.');
    }
    setBusy(false);
  }

  async function applyAssign() {
    const pic = bulkPic.trim();
    const due = bulkDue;
    if (!selectedRows.length || (!pic && !due)) return;
    setBusy(true);
    try {
      await api('/api/findings/assign', {
        method: 'POST',
        body: JSON.stringify({
          items: selectedRows.map((x) => ({ src: x.src, id: x.aid, n: x.n })),
          ...(pic ? { pic } : {}),
          ...(due ? { due } : {}),
        }),
      });
      toast(`${selectedRows.length} temuan diperbarui`);
      setBulkPic('');
      setBulkDue('');
      setSelected(new Set());
      reload();
    } catch (e) {
      toast(e instanceof Error && e.message ? e.message : 'Gagal memperbarui PIC/due date.');
    }
    setBusy(false);
  }

  function verifyFinding(x: Row) {
    if (!rootCauseValue(x)) {
      toast('Root cause belum diisi produksi.');
      return;
    }
    if (!(x.f.donePhotos || []).length) {
      toast('Bukti action plan belum ada.');
      return;
    }
    patch(x, { status: 'Closed', closedAt: wibDate(), closeNote: '' });
  }

  return (
    <>
      <div>
        <h2>{role === 'prod' ? 'Action Plan · ' + scopeName : 'Tindak Lanjut Temuan'}</h2>
        <p className="muted" style={{ margin: '4px 0 0' }}>
          Isi action plan, PIC, dan due date. Deadline {autoCloseDayLabel(autoClose.day)} {autoClose.time} WIB: temuan yang
          belum Closed otomatis ditutup. Tanpa action plan dan bukti, temuan tetap Closed dengan keterangan “Tidak submit
          tepat waktu”. Foto bukti bisa dihapus/diganti sebelum Closed; setelah Closed foto tidak bisa diubah. Skor audit
          tidak berubah.
        </p>
      </div>

      <DeadlineCountdown schedule={autoClose} />

      <div className="finds-search">
        <label className="f">
          Cari temuan
          <input
            type="search"
            value={q}
            placeholder="Temuan, root cause, PIC, area..."
            onChange={(e) => {
              setSelected(new Set());
              setQ(e.target.value);
            }}
          />
        </label>
        <label className="f">
          Bukti action plan
          <select
            value={evidence}
            onChange={(e) => {
              setSelected(new Set());
              setEvidence(e.target.value);
            }}
          >
            <option value="all">Semua</option>
            <option value="yes">Sudah ada</option>
            <option value="no">Belum ada</option>
          </select>
        </label>
        <span className="muted" style={{ fontSize: 12, alignSelf: 'end', paddingBottom: 10 }}>
          {list.length} temuan
        </span>
      </div>

      <div className="filters finds-filters">
        <label className="f">
          Status
          <select value={filters.fstatus} onChange={(e) => setFilter({ fstatus: e.target.value })}>
            {[['open', 'Belum closed'], ['verify', 'Menunggu Verifikasi'], ['overdue', 'Lewat due date'], ['closed', 'Closed'], ['all', 'Semua']].map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </label>
        <label className="f">
          Area / unit
          <select value={filters.farea} onChange={(e) => setFilter({ farea: e.target.value })}>
            <option value="all">Semua</option>
            {areaOpts.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </label>
        <label className="f">
          Dari
          <input type="date" value={filters.from} onChange={(e) => setFilter({ from: e.target.value, preset: 'custom' })} />
        </label>
        <label className="f">
          Sampai
          <input type="date" value={filters.to} onChange={(e) => setFilter({ to: e.target.value, preset: 'custom' })} />
        </label>
        <div className="finds-actions">
          <button
            className={selectMode ? 'btn' : 'btn ghost'}
            type="button"
            onClick={() => {
              setSelectMode((v) => !v);
              setSelected(new Set());
            }}
          >
            {selectMode ? 'Selesai pilih' : 'Pilih temuan'}
          </button>
          {role !== 'prod' && (
            <button
              className="btn ghost"
              type="button"
              onClick={async () => {
                const rows: FindingExportRow[] = list.map((x) => ({ date: x.date, area: x.area, n: x.n, t: x.t, finding: x.f.finding, rootCause: x.f.rootCause, plan: x.f.plan, pic: x.f.pic, due: x.f.due, status: x.f.status, photos: x.f.photos, donePhotos: x.f.donePhotos, closedAt: x.f.closedAt, closeNote: x.f.closeNote, closeType: x.f.closeType }));
                download('temuan-audit-internal.xlsx', await xlsxFinds(rows), XLSX_MIME);
              }}
            >
              Unduh Excel temuan
            </button>
          )}
        </div>
      </div>

      {selectMode && (
        <div
          className="card"
          style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, padding: '12px 14px', marginBottom: 12 }}
        >
          <b>{selectedRows.length} dipilih</b>
          {role === 'admin' && (
            <button
              className="btn ghost sm"
              type="button"
              disabled={!list.length}
              onClick={() => setSelected(selectedRows.length === list.length && list.length ? new Set() : new Set(list.map(rowKey)))}
            >
              {selectedRows.length === list.length && list.length ? 'Batal pilih semua' : 'Pilih semua'}
            </button>
          )}
          <input
            type="text"
            placeholder="PIC"
            aria-label="PIC untuk temuan terpilih"
            value={bulkPic}
            onChange={(e) => setBulkPic(e.target.value)}
            style={{ maxWidth: 170 }}
          />
          <input
            type="date"
            aria-label="Due date untuk temuan terpilih"
            value={bulkDue}
            onChange={(e) => setBulkDue(e.target.value)}
            style={{ maxWidth: 160 }}
          />
          <button
            className="btn ghost sm"
            type="button"
            disabled={busy || !selectedRows.length || (!bulkPic.trim() && !bulkDue)}
            onClick={applyAssign}
          >
            Terapkan PIC/Due
          </button>
          {role === 'prod' ? (
            <button
              className="btn sm"
              type="button"
              disabled={busy || !selectedRows.length || submitMissingRoot}
              title={submitMissingRoot ? 'Isi root cause semua temuan terpilih dulu.' : undefined}
              onClick={() => openBulk('Menunggu Verifikasi')}
            >
              Ajukan verifikasi
            </button>
          ) : (
            <button
              className="btn sm"
              type="button"
              disabled={busy || !selectedRows.length || verifyMissingRoot}
              title={verifyMissingRoot ? 'Root cause temuan terpilih belum diisi produksi.' : undefined}
              onClick={() => openBulk('Closed')}
            >
              Verifikasi &amp; tutup
            </button>
          )}
          {role !== 'prod' && (
            <button className="btn sm" type="button" disabled={busy || !selectedRows.length} onClick={() => openBulk('Open')}>
              Buka kembali
            </button>
          )}
          {role === 'prod' && (
            <span className="muted" style={{ fontSize: 12 }}>
              Buka kembali hanya dapat dilakukan auditor/admin.
            </span>
          )}
        </div>
      )}

      {!list.length && <div className="card empty">Tidak ada temuan pada filter ini.</div>}

      {list.map((x) => {
        const st = x.f.status || 'Open';
        const od = st !== 'Closed' && x.f.due && x.f.due < t;
        const rcValue = rootCauseValue(x);
        const closedLabel =
          st === 'Closed'
            ? x.f.closeType === 'auto'
              ? 'Closed otomatis'
              : x.f.closeType === 'verified'
                ? 'Closed terverifikasi'
                : 'Closed'
            : st;
        const canAddFindingPhoto = role !== 'prod' && st !== 'Closed';
        const canAddDonePhoto = st !== 'Closed';
        const photoBlock = (
          key: 'photos' | 'donePhotos',
          ids: string[] | undefined,
          emptyText: string,
          canUpload: boolean,
          hint?: string,
          removable?: boolean,
          onRemove?: (id: string) => void,
        ) => {
          const urls = (ids || []).map((p) => `/api/photos/${p}`);
          const dk = x.src + x.aid + x.n + ':' + key;
          const photos = urls.length ? (
            <div className="ph-list">
              {urls.map((u, k) => (
                <div className="ph-item" key={u}>
                  <Image
                    className="thumb"
                    src={u}
                    alt="Foto bukti temuan"
                    width={84}
                    height={84}
                    unoptimized
                    onClick={() => openPhoto(urls, k)}
                  />
                  {removable && onRemove && ids?.[k] && (
                    <button
                      type="button"
                      className="ph-x"
                      aria-label="Hapus foto"
                      title="Hapus foto"
                      onClick={(e) => {
                        e.stopPropagation();
                        onRemove(ids[k]);
                      }}
                    >
                      ×
                    </button>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <span className="muted" style={{ fontSize: 12 }}>{emptyText}</span>
          );
          if (!canUpload)
            return (
              <div className="ph-readonly">
                {photos}
                {hint && <span className="muted" style={{ fontSize: 12 }}>{hint}</span>}
              </div>
            );
          return (
            <div className="ph">
              <div
                className={'ph-drop' + (dragKey === dk ? ' drag' : '')}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragKey(dk);
                }}
                onDragLeave={() => setDragKey((k) => (k === dk ? null : k))}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragKey(null);
                  addPhotos(x, key, e.dataTransfer.files);
                }}
              >
                {photos}
              </div>
              <div className="ph-btns" style={{ marginTop: 6 }}>
                <label className="btn ghost sm">
                  Ambil foto
                  <input type="file" accept="image/*" capture="environment" hidden onChange={(e) => addPhotos(x, key, e.target.files)} />
                </label>
                <label className="btn ghost sm">
                  Dari galeri
                  <input type="file" accept="image/*" multiple hidden onChange={(e) => addPhotos(x, key, e.target.files)} />
                </label>
              </div>
              {hint && <span className="muted" style={{ fontSize: 12 }}>{hint}</span>}
            </div>
          );
        };
        return (
          <article className="card fcard" key={x.src + x.aid + x.n}>
            <div className="hd">
              {selectMode && (
                <input
                  type="checkbox"
                  aria-label={`Pilih temuan ${x.area} #${nl(x.n)}`}
                  checked={selected.has(rowKey(x))}
                  onChange={() => toggleSelected(x)}
                  style={{ width: 18, height: 18, accentColor: 'var(--accent)' }}
                />
              )}
              <b>{x.area}</b>
              <span className="mono muted">#{nl(x.n)}</span>
              <span className="muted">{dateLabel(x.date)}</span>
              <span className={`pill ${st === 'Closed' ? 'good' : od ? 'bad' : st === 'Progress' || st === 'Menunggu Verifikasi' ? 'warn' : 'na'}`}>{od ? 'Lewat due date' : closedLabel}</span>
              {st === 'Menunggu Verifikasi' && role !== 'prod' && (
                <button className="btn sm" type="button" disabled={busy} onClick={() => verifyFinding(x)}>
                  Verifikasi
                </button>
              )}
              {x.f.closedAt && st === 'Closed' && <span className="muted" style={{ fontSize: 12 }}>closed {dateLabel(x.f.closedAt)}</span>}
              {x.f.closeNote && st === 'Closed' && <span style={{ fontSize: 12, color: 'var(--bad)' }}>{x.f.closeNote}</span>}
            </div>
            <div className="muted">{x.t}</div>
            <div className="find">{x.f.finding}</div>
            {role === 'prod' ? (
              <label className="f">
                Root cause <span style={{ color: 'var(--bad)' }}>*</span>
                <textarea
                  value={rootCauseDrafts[rowKey(x)] ?? x.f.rootCause ?? ''}
                  placeholder="Penyebab utama temuan (wajib sebelum diajukan)"
                  aria-required="true"
                  onChange={(e) => setRootCauseDrafts((prev) => ({ ...prev, [rowKey(x)]: e.target.value }))}
                  onBlur={(e) => patch(x, { rootCause: e.target.value })}
                />
                {!rcValue && (
                  <span style={{ fontSize: 12, fontWeight: 400, color: 'var(--bad)' }}>
                    Root cause wajib diisi sebelum ajukan verifikasi atau ditutup.
                  </span>
                )}
              </label>
            ) : (
              <div style={{ display: 'grid', gap: 4 }}>
                <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--muted)', letterSpacing: '0.03em' }}>
                  Root cause <span style={{ color: 'var(--bad)' }}>*</span>
                </span>
                <div
                  style={{
                    minHeight: 40,
                    padding: '9px 10px',
                    border: '1px solid var(--line)',
                    borderRadius: 6,
                    background: 'var(--surface2)',
                    color: x.f.rootCause ? 'var(--ink)' : 'var(--bad)',
                  }}
                >
                  {x.f.rootCause || 'Belum diisi produksi'}
                </div>
              </div>
            )}
            <div>
              <div className="f" style={{ display: 'block', marginBottom: 6 }}>Foto temuan</div>
              {photoBlock(
                'photos',
                x.f.photos,
                'Tidak ada foto temuan',
                canAddFindingPhoto,
                role === 'prod'
                  ? 'Foto temuan hanya dapat diunggah oleh auditor/admin.'
                  : st === 'Closed'
                    ? 'Temuan sudah Closed. Foto temuan tidak dapat ditambah/diganti lagi.'
                    : 'Klik × pada foto untuk menghapus, lalu unggah foto pengganti.',
                canAddFindingPhoto,
                (id) => setConfirmPhoto({ x, key: 'photos', id }),
              )}
            </div>
            <label className="f">
              Action plan
              <textarea defaultValue={x.f.plan || ''} onBlur={(e) => patch(x, { plan: e.target.value })} />
            </label>
            <div className="fgrid">
              <label className="f">
                PIC
                <input type="text" defaultValue={x.f.pic || ''} onBlur={(e) => patch(x, { pic: e.target.value })} />
              </label>
              <label className="f">
                Due date
                <input type="date" defaultValue={x.f.due || ''} onBlur={(e) => patch(x, { due: e.target.value })} />
              </label>
              <label className="f">
                Status
                <select
                  value={st}
                  disabled={role === 'prod' && st === 'Closed'}
                  title={role === 'prod' && st === 'Closed' ? 'Hanya auditor/admin yang dapat membuka kembali temuan Closed.' : undefined}
                  onChange={(e) => {
                    const next = e.target.value;
                    const rootCause = rootCauseValue(x);
                    if (next === 'Closed' || next === 'Menunggu Verifikasi') {
                      if (next === 'Closed' && st !== 'Menunggu Verifikasi') {
                        toast('Temuan harus diajukan untuk verifikasi terlebih dahulu.');
                        reload();
                        return;
                      }
                      if (role === 'prod' && next === 'Closed') {
                        toast('Final Closed hanya dapat diverifikasi auditor/admin.');
                        reload();
                        return;
                      }
                      if (!rootCause) {
                        toast('Isi root cause dulu sebelum diajukan atau ditutup.');
                        reload();
                        return;
                      }
                      if (!(x.f.donePhotos || []).length) {
                        toast('Unggah foto bukti action plan dulu.');
                        reload();
                        return;
                      }
                    }
                    const patchObj: Record<string, unknown> = {
                      status: next,
                      closedAt: next === 'Closed' ? wibDate() : '',
                      closeNote: '',
                    };
                    if (role === 'prod' && rootCause !== (x.f.rootCause || '').trim()) patchObj.rootCause = rootCause;
                    patch(x, patchObj);
                  }}
                >
                  {STATUSES.map((s) => (
                    <option
                      key={s}
                      value={s}
                      disabled={
                        (role === 'prod' && s === 'Closed') ||
                        (role !== 'prod' && s === 'Closed' && st !== 'Menunggu Verifikasi') ||
                        (!rcValue && (s === 'Menunggu Verifikasi' || s === 'Closed'))
                      }
                    >
                      {s}
                    </option>
                  ))}
                </select>
                {role === 'prod' && st === 'Closed' && (
                  <span className="muted" style={{ fontSize: 12 }}>
                    Hanya auditor/admin yang dapat membuka kembali temuan Closed.
                  </span>
                )}
              </label>
            </div>
            <div>
              <div className="f" style={{ display: 'block', marginBottom: 6 }}>Bukti action plan (wajib sebelum Closed)</div>
              {photoBlock(
                'donePhotos',
                x.f.donePhotos,
                'Belum ada bukti.',
                canAddDonePhoto,
                st === 'Closed'
                  ? 'Temuan sudah Closed. Foto bukti tidak dapat ditambah/diganti lagi.'
                  : 'Klik × pada foto untuk menghapus, lalu unggah foto pengganti.',
                canAddDonePhoto,
                (id) => setConfirmPhoto({ x, key: 'donePhotos', id }),
              )}
            </div>
          </article>
        );
      })}

      {role === 'prod' && (
        <div className="muted" style={{ fontSize: 12 }}>
          Anda dapat mengisi action plan dan mengunggah foto bukti sendiri.{' '}
          <button className="btn ghost sm" type="button" onClick={() => router.push(isDept ? '/departemen' : '/dashboard')}>
            Kembali ke tren
          </button>
        </div>
      )}
      {confirmPhoto && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="confirm-photo-title">
          <div className="modal-card">
            <span className="modal-ic">
              <IconAlert size={22} />
            </span>
            <h3 id="confirm-photo-title">{confirmPhoto.key === 'photos' ? 'Hapus foto temuan?' : 'Hapus bukti action plan?'}</h3>
            <p className="muted">Foto yang dihapus tidak dapat dikembalikan. Pastikan foto ini memang salah.</p>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button className="btn ghost" type="button" onClick={() => setConfirmPhoto(null)}>
                Batal
              </button>
              <button
                className="btn danger"
                type="button"
                disabled={busy}
                onClick={() => {
                  const target = confirmPhoto;
                  setConfirmPhoto(null);
                  removePhoto(target.x, target.key, target.id);
                }}
              >
                Hapus foto
              </button>
            </div>
          </div>
        </div>
      )}
      {bulkConfirm && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="bulk-status-title">
          <div className="modal-card">
            <span className="modal-ic">
              <IconAlert size={22} />
            </span>
            <h3 id="bulk-status-title">
              {bulkConfirm.status === 'Closed'
                ? `Verifikasi & tutup ${bulkConfirm.items.length} temuan?`
                : bulkConfirm.status === 'Menunggu Verifikasi'
                  ? `Ajukan ${bulkConfirm.items.length} temuan untuk verifikasi?`
                  : `Buka kembali ${bulkConfirm.items.length} temuan?`}
            </h3>
            <p className="muted">
              {bulkConfirm.status === 'Closed'
                ? 'Status semua temuan terpilih akan diubah menjadi Closed.'
                : bulkConfirm.status === 'Menunggu Verifikasi'
                  ? 'Status semua temuan terpilih akan diubah menjadi Menunggu Verifikasi.'
                  : 'Status semua temuan terpilih akan diubah kembali menjadi Open.'}
            </p>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button className="btn ghost" type="button" onClick={() => setBulkConfirm(null)}>
                Batal
              </button>
              <button className="btn" type="button" disabled={busy} onClick={applyBulk}>
                {bulkConfirm.status === 'Closed'
                  ? 'Verifikasi & tutup'
                  : bulkConfirm.status === 'Menunggu Verifikasi'
                    ? 'Ajukan verifikasi'
                    : 'Buka kembali'}
              </button>
            </div>
          </div>
        </div>
      )}
      {busy && <div className="toast">Menyimpan…</div>}
    </>
  );
}
