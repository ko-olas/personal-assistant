const pad = (n: number) => String(n).padStart(2, '0');

/** Date → 'YYYY-MM-DD' (로컬) */
export function toDateStr(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Date → 'YYYY-MM-DDTHH:mm:ss' (로컬, 시간대 표기 없음) */
export function toLocalIso(d: Date): string {
  return `${toDateStr(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** 'YYYY-MM-DD' 또는 'YYYY-MM-DDTHH:mm[:ss]' → 로컬 Date */
export function parseLocal(s: string): Date {
  const [datePart, timePart] = s.split('T');
  const [y, m, d] = datePart.split('-').map(Number);
  if (!timePart) return new Date(y, m - 1, d);
  const [hh, mm, ss] = timePart.replace(/(Z|[+-]\d\d:?\d\d)$/, '').split(':').map(Number);
  return new Date(y, m - 1, d, hh || 0, mm || 0, ss || 0);
}

export function addDays(d: Date, n: number): Date {
  const r = new Date(d);
  r.setDate(r.getDate() + n);
  return r;
}

export function addMinutes(d: Date, n: number): Date {
  return new Date(d.getTime() + n * 60_000);
}

export function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

export function sameDay(a: Date, b: Date): boolean {
  return toDateStr(a) === toDateStr(b);
}

export function timeStr(s: string): string {
  const d = parseLocal(s);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export const TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Seoul';

const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

export function koreanDate(d: Date): string {
  return `${d.getMonth() + 1}월 ${d.getDate()}일 (${WEEKDAYS[d.getDay()]})`;
}

export function reminderLabel(min: number, allDay: boolean): string {
  if (allDay) {
    // 종일 일정의 알림은 '자정 기준 몇 분 전'이므로 전날 시각으로 표시
    const daysBefore = Math.ceil(min / 1440);
    const at = daysBefore * 1440 - min; // 해당 날 자정 이후 분
    const h = Math.floor(at / 60), m = at % 60;
    const dayLabel = daysBefore === 0 ? '당일' : daysBefore === 1 ? '전날' : `${daysBefore}일 전`;
    return `${dayLabel} ${h}시${m ? ` ${m}분` : ''}`;
  }
  if (min === 0) return '정시';
  if (min < 60) return `${min}분 전`;
  if (min < 1440) return `${min / 60}시간 전`;
  return `${min / 1440}일 전`;
}

/** 올해가 아니면 연도도 붙인 날짜 */
export function koreanDateYear(d: Date, now = new Date()): string {
  return `${d.getFullYear() === now.getFullYear() ? '' : `${d.getFullYear()}년 `}${koreanDate(d)}`;
}
