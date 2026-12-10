import type { AppointmentSlot } from '../types/domain';

export function getLocalDateKey(iso: string): string {
  const d = new Date(iso);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function formatDayShort(dateKey: string): { weekday: string; dateLabel: string } {
  const [y, m, d] = dateKey.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  const weekday = date.toLocaleDateString('cs-CZ', { weekday: 'short' });
  const dateLabel = `${d}. ${m}.`;
  return { weekday, dateLabel };
}

export function formatSlotDateLong(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString('cs-CZ', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

export function formatSlotTime(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleTimeString('cs-CZ', {
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatDateTimeCompact(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return d.toLocaleString('cs-CZ', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function groupSlotsByDay(slots: AppointmentSlot[]): Map<string, AppointmentSlot[]> {
  const map = new Map<string, AppointmentSlot[]>();
  for (const slot of slots) {
    const key = getLocalDateKey(slot.start_time);
    const arr = map.get(key) ?? [];
    arr.push(slot);
    map.set(key, arr);
  }
  return map;
}
