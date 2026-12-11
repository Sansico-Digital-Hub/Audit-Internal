const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;

export function wibClock(now = Date.now()) {
  const d = new Date(now + WIB_OFFSET_MS);
  return { date: d.toISOString().slice(0, 10), minutes: d.getUTCHours() * 60 + d.getUTCMinutes() };
}

export const wibDate = (now = Date.now()) => wibClock(now).date;
