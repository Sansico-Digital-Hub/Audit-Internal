'use client';

import { useEffect, useState } from 'react';
import { autoCloseDayLabel, nextAutoCloseAt, type AutoCloseSchedule } from '@/lib/auto-close-schedule';

function remainingText(ms: number) {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const parts: string[] = [];
  if (days) parts.push(`${days} hari`);
  if (hours) parts.push(`${hours} jam`);
  parts.push(`${mins} menit`);
  parts.push(`${secs} detik`);
  return parts.join(' ');
}

export function DeadlineCountdown({ schedule }: { schedule: AutoCloseSchedule }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const target = nextAutoCloseAt(schedule, now);
  return (
    <div className="banner" style={{ marginTop: 10, marginBottom: 12 }}>
      Auto-close temuan berikutnya: <b>{autoCloseDayLabel(schedule.day)} {schedule.time} WIB</b> · sisa{' '}
      <b>{remainingText(target - now)}</b>
    </div>
  );
}
