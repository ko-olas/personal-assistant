import { addDays, addMinutes, startOfDay } from './date';
import type { ItemType } from '../types';

export interface QuickResult {
  type: ItemType;
  title: string;
  start: Date;
  end?: Date;
  allDay: boolean;
}

const DAY_WORDS: Record<string, number> = { 오늘: 0, 내일: 1, 모레: 2, 글피: 3 };
const WEEK = '일월화수목금토';
const TIME = '(오전|오후|아침|점심|저녁|밤|새벽)?\\s*(\\d{1,2})(?:시(?!간)(?:\\s*(\\d{1,2})분|\\s*(반))?|:(\\d{2}))';
/** 날짜·시간 뒤에 붙는 말 */
const TAIL = '(?:에|까지|부터)?(?=\\s|$)';

function toMinutes(m: (string | undefined)[]): number | null {
  const [part, hh, mm, half, colon] = m;
  let h = Number(hh);
  const min = half ? 30 : Number(mm ?? colon ?? 0);
  if (h > 24 || min > 59) return null;
  if (part === '오후' || part === '저녁') h = h < 12 ? h + 12 : h;
  else if (part === '밤') h = h === 12 ? 24 : h >= 6 && h < 12 ? h + 12 : h;
  else if (part === '점심') h = h < 6 ? h + 12 : h;
  else if (part) h = h === 12 ? 0 : h;
  else if (h >= 1 && h <= 6 && colon === undefined) h += 12; // '3시'는 보통 오후 3시
  return h * 60 + min;
}

/**
 * 한 줄 입력 해석. 예: '내일 3시 치과', '금요일 저녁 7시 반 회식', '1/5 관리비 납부'
 * 시간이 있으면 일정, 없으면 할 일로 봅니다.
 */
export function parseQuick(text: string, now = new Date()): QuickResult {
  let rest = ` ${text.trim()} `;
  const today = startOfDay(now);
  let day: Date | null = null;

  /** 일치하면 문장에서 떼어 내고 결과를 돌려줌. use가 false를 주면 떼지 않음 */
  const take = (pattern: string, use: (m: RegExpMatchArray) => boolean | void): boolean => {
    const m = rest.match(new RegExp(`(?<=\\s)${pattern}${TAIL}`));
    if (!m || use(m) === false) return false;
    rest = rest.replace(m[0], ' ');
    return true;
  };
  const monthDay = (month: number, d: number): Date | null => {
    const at = (y: number) => new Date(y, month - 1, d);
    if (at(2028).getMonth() !== month - 1 || d < 1) return null; // 없는 날짜 (2028 = 윤년)
    return at(today.getFullYear()) >= today ? at(today.getFullYear()) : at(today.getFullYear() + 1);
  };

  // ---- 지금부터 N분/시간 뒤 ----
  let start: Date | null = null;
  take('(\\d{1,3})(분|시간)\\s*(?:뒤|후)', (m) => {
    start = addMinutes(now, Number(m[1]) * (m[2] === '분' ? 1 : 60));
    start.setSeconds(0, 0);
  });

  // ---- 날짜 ----
  if (!start) {
    void (
      take('(오늘|내일|모레|글피)', (m) => { day = addDays(today, DAY_WORDS[m[1]]); }) ||
      take('(\\d{1,2})(일|주)\\s*(?:뒤|후)', (m) => { day = addDays(today, Number(m[1]) * (m[2] === '주' ? 7 : 1)); }) ||
      take('(다다음\\s?주|다음\\s?주|담주|이번\\s?주)\\s*([월화수목금토일])(?:요일)?', (m) => {
        const weeks = m[1].startsWith('다다음') ? 2 : m[1].startsWith('이번') ? 0 : 1;
        const monday = addDays(today, -((today.getDay() + 6) % 7));
        day = addDays(monday, weeks * 7 + ((WEEK.indexOf(m[2]) + 6) % 7));
      }) ||
      take('([월화수목금토일])요일', (m) => {
        day = addDays(today, (WEEK.indexOf(m[1]) - today.getDay() + 7) % 7);
      }) ||
      take('(\\d{1,2})(?:월\\s*|/)(\\d{1,2})일?', (m) => {
        day = monthDay(Number(m[1]), Number(m[2]));
        return !!day;
      }) ||
      take('(?<!월\\s+)(\\d{1,2})일', (m) => {
        const d = Number(m[1]);
        for (let i = 0; i < 3 && d >= 1 && d <= 31; i++) {
          const c = new Date(today.getFullYear(), today.getMonth() + i, d);
          if (c.getDate() === d && c >= today) {
            day = c;
            return true;
          }
        }
        return false;
      })
    );
  }

  // ---- 시간 ----
  let from: number | null = null;
  let to: number | null = null;
  if (!start) {
    void (
      take(`${TIME}\\s*(?:부터|~|-)\\s*${TIME}`, (m) => {
        from = toMinutes(m.slice(1, 6));
        to = toMinutes(m.slice(6, 11));
        if (from !== null && to !== null && to <= from && to + 720 > from) to += 720;
        return from !== null;
      }) || take(TIME, (m) => (from = toMinutes(m.slice(1, 6))) !== null)
    );
  }

  const title = rest.replace(/\s+/g, ' ').trim();
  if (start) return { type: 'event', title: title || '새 일정', start, allDay: false };
  if (from === null) return { type: 'task', title: title || '할 일', start: day ?? today, allDay: true };

  let base: Date = day ?? today;
  if (!day && addMinutes(base, from) < now) base = addDays(base, 1); // 이미 지난 시각이면 내일
  return {
    type: 'event',
    title: title || '새 일정',
    start: addMinutes(base, from),
    end: to !== null && to > from ? addMinutes(base, to) : undefined,
    allDay: false,
  };
}
