import { PRODUCT_SECTIONS } from './constants';
import { calcOf, cmp, nl } from './scoring';
import type { Audit, DeptAudit } from './types';

export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

type CellValue = string | number | null | undefined;
type ColSpec = { min?: number; max?: number; format?: string };
interface SheetSpec {
  name: string;
  rows: CellValue[][];
  cols: ColSpec[];
}

function colWidth(rows: CellValue[][], col: number, min = 10, max = 35) {
  let width = min;
  for (const row of rows) {
    const text = String(row[col] ?? '');
    for (const line of text.split(/\r?\n/)) width = Math.max(width, line.length + 2);
    if (width >= max) return max;
  }
  return Math.min(max, Math.max(8, width));
}

function makeSheet(XLSX: typeof import('xlsx'), spec: SheetSpec) {
  const ws = XLSX.utils.aoa_to_sheet(spec.rows);
  const nCols = Math.max(...spec.rows.map((r) => r.length), 0);
  ws['!cols'] = Array.from({ length: nCols }, (_, c) => {
    const cfg = spec.cols[c] || {};
    return { wch: colWidth(spec.rows, c, cfg.min, cfg.max) };
  });
  spec.rows.forEach((row, r) => {
    row.forEach((value, c) => {
      const format = spec.cols[c]?.format;
      if (!format || typeof value !== 'number') return;
      const cell = ws[XLSX.utils.encode_cell({ r, c })];
      if (cell) cell.z = format;
    });
  });
  if (spec.rows.length > 1 && nCols) {
    ws['!autofilter'] = {
      ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: spec.rows.length - 1, c: nCols - 1 } }),
    };
  }
  ws['!rows'] = [{ hpt: 20 }];
  return ws;
}

async function buildXlsx(sheets: SheetSpec[]): Promise<ArrayBuffer> {
  const XLSX = await import('xlsx');
  const wb = XLSX.utils.book_new();
  sheets.forEach((spec) => XLSX.utils.book_append_sheet(wb, makeSheet(XLSX, spec), spec.name));
  return XLSX.write(wb, { bookType: 'xlsx', type: 'array', compression: true }) as ArrayBuffer;
}

const round2 = (v: number | null | undefined) => (v == null ? '' : +v.toFixed(2));

export async function xlsxScores(audits: Audit[], resolveArea: (id: string) => string) {
  const rows: CellValue[][] = [
    ['Tanggal', 'Area', 'Auditor', 'Auditee', ...PRODUCT_SECTIONS.map((s) => `${s.name} (${s.w})`), 'Skor total', 'Jumlah DM'],
  ];
  audits
    .map((a) => ({ a, c: calcOf(a) }))
    .sort((x, y) => cmp(x.a, y.a))
    .forEach(({ a, c }) =>
      rows.push([
        a.date,
        a.areaName || resolveArea(a.areaId),
        a.auditor,
        a.auditee,
        ...c.secs.map((s) => round2(s.pts)),
        round2(c.total),
        c.dm,
      ]),
    );
  return buildXlsx([
    {
      name: 'Skor Produksi',
      rows,
      cols: [
        { min: 12, max: 14 },
        { min: 12, max: 32 },
        { min: 14, max: 30 },
        { min: 14, max: 30 },
        ...PRODUCT_SECTIONS.map(() => ({ min: 12, max: 16, format: '0.00' })),
        { min: 12, max: 14, format: '0.00' },
        { min: 10, max: 12, format: '0' },
      ],
    },
  ]);
}

export async function xlsxDept(daudits: DeptAudit[], resolveUnit: (id: string) => string) {
  const rows: CellValue[][] = [['Tanggal', 'Departemen', 'Unit', 'Auditor', 'Auditee', 'Skor total', 'Jumlah DM']];
  daudits
    .slice()
    .sort(cmp)
    .forEach((a) => {
      const c = calcOf(a);
      rows.push([
        a.date,
        a.dept || '',
        a.unitName || resolveUnit(a.unit),
        a.auditor,
        a.auditee,
        round2(c.total),
        c.dm,
      ]);
    });
  return buildXlsx([
    {
      name: 'Skor Departemen',
      rows,
      cols: [
        { min: 12, max: 14 },
        { min: 16, max: 26 },
        { min: 16, max: 30 },
        { min: 14, max: 30 },
        { min: 14, max: 30 },
        { min: 12, max: 14, format: '0.00' },
        { min: 10, max: 12, format: '0' },
      ],
    },
  ]);
}

export interface FindingExportRow {
  date: string;
  area: string;
  n: number;
  t: string;
  finding: string;
  rootCause?: string;
  plan?: string;
  pic?: string;
  due?: string;
  status?: string;
  photos?: string[];
  donePhotos?: string[];
  closedAt?: string;
  closeNote?: string;
  closeType?: string;
}

export async function xlsxFinds(rowsIn: FindingExportRow[]) {
  const rows: CellValue[][] = [
    ['Tanggal', 'Area', 'No', 'Poin audit', 'Temuan', 'Root cause', 'Action plan', 'PIC', 'Due date', 'Status', 'Jumlah foto temuan', 'Jumlah bukti action plan', 'Tanggal closed', 'Keterangan close', 'Jenis close'],
  ];
  rowsIn.forEach((x) =>
    rows.push([
      x.date,
      x.area,
      nl(x.n),
      x.t,
      x.finding,
      x.rootCause || '',
      x.plan || '',
      x.pic || '',
      x.due || '',
      x.status || 'Open',
      (x.photos || []).length,
      (x.donePhotos || []).length,
      x.closedAt || '',
      x.closeNote || '',
      x.closeType === 'auto' ? 'Closed otomatis' : x.closeType === 'verified' ? 'Closed terverifikasi' : '',
    ]),
  );
  return buildXlsx([
    {
      name: 'Temuan',
      rows,
      cols: [
        { min: 12, max: 14 },
        { min: 14, max: 28 },
        { min: 7, max: 9 },
        { min: 35, max: 60 },
        { min: 40, max: 60 },
        { min: 35, max: 60 },
        { min: 35, max: 60 },
        { min: 14, max: 22 },
        { min: 12, max: 14 },
        { min: 14, max: 20 },
        { min: 14, max: 18, format: '0' },
        { min: 14, max: 26, format: '0' },
        { min: 12, max: 14 },
        { min: 20, max: 32 },
        { min: 14, max: 20 },
      ],
    },
  ]);
}
