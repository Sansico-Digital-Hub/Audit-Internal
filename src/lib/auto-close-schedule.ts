export type AutoCloseSchedule = { day: number; time: string };

// 1 = Senin ... 7 = Minggu. Default: Selasa 18:00 WIB.
export const DEFAULT_AUTO_CLOSE: AutoCloseSchedule = { day: 2, time: '18:00' };

export const AUTO_CLOSE_DAYS = [
  { value: 1, label: 'Senin' },
  { value: 2, label: 'Selasa' },
  { value: 3, label: 'Rabu' },
  { value: 4, label: 'Kamis' },
  { value: 5, label: 'Jumat' },
  { value: 6, label: 'Sabtu' },
  { value: 7, label: 'Minggu' },
];

export function normalizeAutoClose(value: unknown): AutoCloseSchedule {
  if (!value || typeof value !== 'object') return DEFAULT_AUTO_CLOSE;
  const v = value as { day?: unknown; time?: unknown };
  const day = Number(v.day);
  const time = String(v.time ?? '');
  if (!Number.isInteger(day) || day < 1 || day > 7 || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
    return DEFAULT_AUTO_CLOSE;
  }
  return { day, time };
}

export function autoCloseMinutes(schedule: AutoCloseSchedule) {
  const [hh, mm] = schedule.time.split(':').map(Number);
  return hh * 60 + mm;
}

export function autoCloseDayLabel(day: number) {
  return AUTO_CLOSE_DAYS.find((d) => d.value === day)?.label ?? 'Selasa';
}
