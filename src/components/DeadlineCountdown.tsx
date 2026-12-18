'use client';

import { useEffect, useState } from 'react';
import { autoCloseDayLabel, nextAutoCloseAt, type AutoCloseSchedule } from '@/lib/auto-close-schedule';

function remainingText(ms: number) {
  const totalMin = Math.max(0, Math.ceil(ms / 60000));
  const days = Math.floor(totalMin / 1440);
  const hours = Math.floor((totalMin % 1440) / 60);
  const mins = totalMin % 60;
  const parts: string[] = [];
  if (days) parts.push(`${days} hari`);
  if (hours) parts.push(`${hours} jam`);
  parts.push(`${mins} menit`);
  return parts.join(' ');
}

export function DeadlineCountdown({ schedule }: { schedule: AutoCloseSchedule }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);

  const target = nextAutoCloseAt(schedule, now);
  return (
    <div className="banner" style={{ marginTop: 10, marginBottom: 12 }}>
      Auto-close berikutnya: <b>{autoCloseDayLabel(schedule.day)} {schedule.time} WIB</b> · sisa{' '}
      <b>{remainingText(target - now)}</b>
    </div>
  );
}
