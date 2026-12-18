export type BulkItem = { src: 'p' | 'd'; id: string; n: number };
export const MAX_BULK_ITEMS = 5000;

export function uniqueBulkItems(value: unknown): BulkItem[] {
  if (!Array.isArray(value)) return [];
  const out = new Map<string, BulkItem>();
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as { src?: unknown; id?: unknown; n?: unknown };
    const n = Number(item.n);
    if ((item.src !== 'p' && item.src !== 'd') || typeof item.id !== 'string' || !Number.isInteger(n)) continue;
    out.set(`${item.src}:${item.id}:${n}`, { src: item.src, id: item.id, n });
  }
  return [...out.values()];
}
