import type { ItemInput, ItemType } from '../types';
import { addDays, addMinutes, toDateStr, toLocalIso } from './date';

/** 새 일정/할 일의 기본값 */
export function newDraft(
  type: ItemType,
  opts: { start?: Date; end?: Date; allDay?: boolean; title?: string; defaultReminder: number },
): ItemInput {
  const now = new Date();
  const allDay = opts.allDay ?? type === 'task';
  let start = opts.start;
  if (!start) {
    // 다음 정각
    start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), now.getHours() + 1);
  }
  let end = opts.end;
  if (allDay) {
    const s = toDateStr(start);
    const e = end && toDateStr(end) > s ? toDateStr(end) : toDateStr(addDays(start, 1));
    return base(type, s, e, true, defaultAllDayReminders(type), opts.title);
  }
  if (!end || end <= start) end = addMinutes(start, type === 'task' ? 30 : 60);
  return base(type, toLocalIso(start), toLocalIso(end), false, [opts.defaultReminder], opts.title);
}

function base(type: ItemType, start: string, end: string, allDay: boolean, reminders: number[], title = ''): ItemInput {
  return { type, title, allDay, start, end, reminders, done: false, repeat: 'none' };
}

/** 시간 없는 할 일은 잊기 쉬우므로 전날 21시에 알림 (당일 아침은 브리핑이 담당) */
export const defaultAllDayReminders = (type: ItemType): number[] => (type === 'task' ? [180] : []);

export const TIMED_REMINDERS = [0, 5, 10, 15, 30, 60, 120, 1440];
/** 종일 항목: 자정 기준 몇 분 전 (전날 18시=360, 전날 21시=180, 전날 9시=900, 당일 0시=0) */
export const ALLDAY_REMINDERS = [900, 360, 180, 0];
