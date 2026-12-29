import { addDays, addMinutes, startOfDay } from './date';
import type { ItemType, Repeat } from '../types';

export interface QuickResult {
  type: ItemType;
  title: string;
  start: Date;
  /** 끝(배타적). 종일 기간이면 마지막 날의 다음 날 */
  end?: Date;
  allDay: boolean;
  repeat: Repeat;
  /** 저장 전에 미리보기에서 알려 줄 말 (못 알아들은 날짜, 담을 수 없는 내용) */
  warnings: string[];
}

const DAY_WORDS: Record<string, number> = {
  그저께: -2, 그제: -2, 어제: -1, 오늘: 0, 내일: 1, 내일모레: 2, 모레: 2, 글피: 3,
};
const REPEAT_WORDS: Record<string, Repeat> = {
  매일: 'daily', 날마다: 'daily', 매주: 'weekly', 매월: 'monthly', 매달: 'monthly', 매년: 'yearly',
};
const WEEK = '일월화수목금토';
const PART = '오전|오후|아침|낮|점심|저녁|밤|새벽';
const CLOCK = '\\d{1,2}(?:시(?!간)(?:\\s*\\d{1,2}분|\\s*반)?|:\\d{2})';
const TIME = `(${PART})?\\s*(\\d{1,2})(?:시(?!간)(?:\\s*(\\d{1,2})분|\\s*(반))?|:(\\d{2}))`;
const WHICH_WEEK = '(?:다다음|다음|이번|지난|저번)\\s?주|담주';
const WHICH_MONTH = '다음\\s?달|담달|이번\\s?달|이달';
const DATE = [
  '\\d{4}[-./]\\d{1,2}[-./]\\d{1,2}\\.?',
  '(?:내년\\s*|올해\\s*|\\d{4}년\\s*)?\\d{1,2}(?:월\\s*|/)\\d{1,2}일?',
  `(?:(?:${WHICH_MONTH})\\s*)?\\d{1,2}일(?!\\s?(?:동안|간))`,
  `(?:(?:${WHICH_WEEK})\\s*)?[${WEEK}]요일`,
  `(?:${WHICH_WEEK})\\s*[${WEEK}]`,
  '(?:(?:이번|다음)\\s?(?:주\\s?)?)?주말',
  Object.keys(DAY_WORDS).join('|'),
].join('|');
/** 날짜·시간 뒤에 붙는 말 */
const TAIL = '(?:에|까지|부터)?(?=\\s|$)';

/** 해석하고 남은 글에 이런 말이 있으면 날짜·시간을 놓친 것으로 봅니다 */
const MISSED = new RegExp(
  `(?<=\\s)(?:\\d{4}[-./]\\d{1,2}[-./]\\d{1,2}|(?:\\d{4}년\\s*)?\\d{1,2}월\\s*\\d{1,2}일|\\d{1,2}/\\d{1,2}(?![\\d/])|\\d{1,2}일(?:\\s?동안|간)?(?=[\\s,~]|까지|부터)|${CLOCK}`
  + `|(?:\\d{1,3}|한|두|세)\\s?(?:주|달|개월)\\s*(?:뒤|후)|[${WEEK}]요일(?=[\\s,~·]|까지|부터)|(?:오늘|내일|모레|글피|어제)(?=[\\s,~]|까지|부터))`,
);
/** 다른 날짜를 이미 알아들었다면 제목의 일부일 수 있는 말 */
const MISSED_IF_NO_DAY = new RegExp(
  `(?<=\\s)(?:${WHICH_WEEK}|${WHICH_MONTH}|다다음\\s?달|지난\\s?달|내년|내후년|작년|주말|월말|말일|\\d{1,2}월)(?=[\\s,~]|에|까지|부터)`,
);
const ODD_REPEAT = /(?<=\s)(?:격주|매주말|평일마다|평일(?=\s+(?:오전|오후|아침|낮|점심|저녁|밤|새벽)?\s*\d)|주말마다|\d{1,2}\s?(?:일|주|달|개월)마다)(?=\s|에|로)/;

function toMinutes(m: (string | undefined)[], part = m[0]): number | null {
  const [, hh = '', mm, half, colon] = m;
  let h = Number(hh);
  const min = half ? 30 : Number(mm ?? colon ?? 0);
  if (h > 24 || min > 59) return null;
  if (part === '오후' || part === '저녁') h = h < 12 ? h + 12 : h;
  else if (part === '밤') h = h === 12 ? 24 : h >= 6 && h < 12 ? h + 12 : h;
  else if (part === '점심' || part === '낮') h = h < 6 ? h + 12 : h;
  else if (part) h = h === 12 ? 0 : h;
  else if (h >= 1 && h <= 6 && !hh.startsWith('0')) h += 12; // '3시', '3:30'은 보통 오후. '03:30'은 그대로
  return h * 60 + min;
}

/** 해석하기 쉽게 표기를 맞춥니다 */
function tidy(text: string): string {
  return ` ${text.trim().replace(/[〜～∼–—]/g, '~')} `
    .replace(/(?<=\s)정오(?=\s|에\s|까지\s|부터\s|~)/g, '낮 12시')
    .replace(/(?<=\s)자정(?=\s|에\s|까지\s|부터\s|~)/g, '밤 12시')
    .replace(/(?<=\s)일주일(?=\s*(?:뒤|후))/g, '1주')
    // '내일3시' → '내일 3시'
    .replace(new RegExp(`(?<=\\s)(${DATE})(?=(?:${PART})?\\s?${CLOCK}|정오|자정)`, 'g'), '$1 ')
    .replace(/(?<=\s)정오(?=\s|에\s|까지\s|부터\s|~)/g, '낮 12시')
    .replace(/(?<=\s)자정(?=\s|에\s|까지\s|부터\s|~)/g, '밤 12시')
    // '3~5시' → '3시~5시'
    .replace(new RegExp(`(?<=\\s)((?:(?:${PART})\\s*)?\\d{1,2})\\s*[~-]\\s*(?=(?:(?:${PART})\\s*)?\\d{1,2}시(?!간))`, 'g'), '$1시~')
    // '7시 오후' → '오후 7시'. 밤·새벽은 '밤 산책'처럼 제목일 수 있어 맨 끝에 있을 때만
    .replace(new RegExp(`(?<=\\s)(?<!(?:${PART})\\s*)(${CLOCK})\\s+(오전|오후|(?:밤|새벽)(?=\\s*$))(?=\\s)`), '$2 $1');
}

const validDate = (y: number, m: number, d: number): Date | null => {
  const r = new Date(y, m - 1, d);
  return r.getMonth() === m - 1 && r.getDate() === d ? r : null;
};

/** 날짜 표현 하나 → 날짜. 연도나 달이 없으면 from과 같거나 그 뒤에서 가장 가까운 날 */
function resolveDate(token: string, today: Date, from = today): Date | null {
  const t = token.replace(/\s+/g, '');
  let m: RegExpMatchArray | null;
  if (t in DAY_WORDS) return addDays(today, DAY_WORDS[t]);
  if ((m = t.match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})\.?$/))) return validDate(+m[1], +m[2], +m[3]);
  if ((m = t.match(/^(내년|올해|\d{4}년)?(\d{1,2})[월/](\d{1,2})일?$/))) {
    const [, year, month, d] = m;
    if (year) {
      const y = year === '내년' ? today.getFullYear() + 1 : year === '올해' ? today.getFullYear() : parseInt(year, 10);
      return validDate(y, +month, +d);
    }
    for (let i = 0; i <= 8; i++) { // 2월 29일은 윤년까지 찾습니다
      const c = validDate(from.getFullYear() + i, +month, +d);
      if (c && c >= from) return c;
    }
    return null;
  }
  if ((m = t.match(/^(다음달|담달|이번달|이달)?(\d{1,2})일$/))) {
    if (m[1]) {
      const c = new Date(today.getFullYear(), today.getMonth() + (/^[다담]/.test(m[1]) ? 1 : 0), 1);
      return validDate(c.getFullYear(), c.getMonth() + 1, +m[2]);
    }
    for (let i = 0; i < 4; i++) {
      const first = new Date(from.getFullYear(), from.getMonth() + i, 1);
      const c = validDate(first.getFullYear(), first.getMonth() + 1, +m[2]);
      if (c && c >= from) return c;
    }
    return null;
  }
  const monday = addDays(today, -((today.getDay() + 6) % 7));
  if (t.endsWith('주말')) { // 토요일로 봅니다. 일요일에 말한 '주말'은 오늘
    if (t.startsWith('다음')) return addDays(monday, 12);
    return today.getDay() === 0 ? today : addDays(monday, 5);
  }
  if ((m = t.match(new RegExp(`^(다다음|다음|담|이번|지난|저번)주([${WEEK}])`)))) {
    const weeks = m[1] === '다다음' ? 2 : m[1] === '이번' ? 0 : /지난|저번/.test(m[1]) ? -1 : 1;
    return addDays(monday, weeks * 7 + ((WEEK.indexOf(m[2]) + 6) % 7));
  }
  if ((m = t.match(new RegExp(`^([${WEEK}])요일$`)))) return addDays(from, (WEEK.indexOf(m[1]) - from.getDay() + 7) % 7);
  return null;
}

/** 기간의 첫날과 마지막 날 */
function resolvePeriod(a: string, b: string, today: Date): [Date, Date] | null {
  const until = (start: Date) => {
    // '1/3~5'의 5는 같은 달의 날짜
    const end = resolveDate(/^\d{1,2}$/.test(b) ? `${b}일` : b, today, start);
    return end && end >= start ? end : null;
  };
  // 이미 시작된 기간: 오늘이 12/28일 때 '12/27~12/30'은 내년이 아니라 올해
  const started = resolveDate(a, today, addDays(today, -62));
  if (started && started < today) {
    const end = until(started);
    if (end && end >= today) return [started, end];
  }
  const start = resolveDate(a, today);
  const end = start && until(start);
  return start && end ? [start, end] : null;
}

/**
 * 한 줄 입력 해석. 예: '내일 3시 치과', '금요일 저녁 7시 반 회식', '1/5 관리비 납부', '매주 월요일 9시 회의', '12/31~1/2 여행'
 * 시간이 있거나 며칠짜리 기간이면 일정, 아니면 할 일로 봅니다.
 */
export function parseQuick(text: string, now = new Date()): QuickResult {
  let rest = tidy(text);
  const today = startOfDay(now);
  const warnings: string[] = [];
  const got: { start: Date | null; day: Date | null; last: Date | null; from: number | null; to: number | null; repeat: Repeat } = {
    start: null, day: null, last: null, from: null, to: null, repeat: 'none',
  };

  /** 일치하면 문장에서 떼어 내고 결과를 돌려줌. use가 false를 주면 떼지 않음 */
  const take = (pattern: string, use: (m: RegExpMatchArray) => boolean | void): boolean => {
    const m = rest.match(new RegExp(`(?<=\\s)${pattern}${TAIL}`));
    if (!m || use(m) === false) return false;
    rest = `${rest.slice(0, m.index)} ${rest.slice(m.index! + m[0].length)}`;
    return true;
  };

  // ---- 지금부터 N분/시간 뒤 ----
  take('(\\d{1,3})(분|시간)\\s*(?:뒤|후)', (m) => {
    got.start = addMinutes(now, Number(m[1]) * (m[2] === '분' ? 1 : 60));
    got.start.setSeconds(0, 0);
  });

  if (!got.start) {
    // ---- 반복 ----
    const oddRepeat = rest.match(ODD_REPEAT)?.[0];
    if (oddRepeat) warnings.push(`'${oddRepeat}' 반복은 아직 정할 수 없어요. 한 번만 추가돼요.`);
    rest = rest.replace(new RegExp(`(?<=\\s)([${WEEK}]요일)마다(?=\\s)`), (_, d) => {
      got.repeat = 'weekly';
      return d;
    });
    const manyDays = new RegExp(`(?<=\\s)매주\\s*[${WEEK}](?:\\s*[,·/~]?\\s*[${WEEK}])+(?:요일)?${TAIL}`).test(rest);
    if (manyDays) warnings.push('여러 요일 반복은 한 번에 담을 수 없어요. 요일마다 따로 추가해 주세요.');
    else take(`매주\\s*([${WEEK}])`, (m) => {
      got.repeat = 'weekly';
      got.day = resolveDate(`${m[1]}요일`, today);
    });
    take(`(${Object.keys(REPEAT_WORDS).join('|')})`, (m) => { got.repeat = REPEAT_WORDS[m[1]]; });
    const repeating = got.repeat !== 'none';
    const noEnd = () => warnings.push('반복이 끝나는 날은 정할 수 없어 계속 반복돼요.');

    // ---- 1박 2일 ---- (뒤의 '2일'을 날짜로 읽지 않도록 먼저)
    let days = 0;
    take('\\d{1,2}박\\s*(\\d{1,2})일', (m) => { days = Number(m[1]); });

    // ---- 날짜 ----
    void (
      got.day ||
      take(`(${DATE})\\s*(?:부터|~|-)\\s*(${DATE}|\\d{1,2})`, (m) => {
        const p = resolvePeriod(m[1], m[2], today);
        if (!p) return false;
        got.day = p[0];
        if (repeating) noEnd();
        else if (p[1] > p[0]) got.last = p[1];
      }) ||
      take('(\\d{1,2})(일|주)\\s*(?:뒤|후)', (m) => { got.day = addDays(today, Number(m[1]) * (m[2] === '주' ? 7 : 1)); }) ||
      take(`(${DATE})`, (m) => {
        const d = resolveDate(m[1], today);
        if (!d) return false;
        if (repeating && m[0].endsWith('까지')) noEnd();
        else got.day = d;
      })
    );

    if (days > 1 && !repeating && !got.last) {
      if (!got.day) warnings.push('시작 날짜가 없어 오늘부터로 봤어요. 날짜를 함께 적어 주세요.');
      got.day ??= today;
      got.last = addDays(got.day, days - 1);
    }

    // ---- 시간 ----
    /** '7시 저녁 약속'의 저녁. 제목에는 그대로 남깁니다 */
    const partAfter = (m: RegExpMatchArray): string | undefined => {
      const after = rest.slice(m.index! + m[0].length).match(new RegExp(`^\\s+(${PART})(?=\\s)`))?.[1];
      const least: Record<string, number> = { 아침: 5, 저녁: 5, 밤: 6 };
      // '6시 기상'은 저녁이 아니라 아침
      if (!after && Number(m[2]) >= 4 && Number(m[2]) < 12 && /(?<=\s)(?:기상|일출|모닝콜)(?=\s)/.test(rest)) return '오전';
      return after && Number(m[2]) >= (least[after] ?? 0) ? after : undefined;
    };
    void (
      take(`${TIME}\\s*(?:부터|~|-)\\s*${TIME}`, (m) => {
        const part = m[1] ?? partAfter(m);
        const b = m.slice(6, 11);
        got.from = toMinutes(m.slice(1, 6), part);
        got.to = toMinutes(b);
        if (got.from === null) return false;
        if (got.to === null) return;
        // '새벽 3시~5시', '04:00~5:00'의 끝도 오전
        const raw = Number(b[1]) * 60 + (b[3] ? 30 : Number(b[2] ?? b[4] ?? 0));
        if (!b[0] && raw > got.from && (/오전|아침|새벽/.test(part ?? '') || m[2].startsWith('0'))) got.to = raw;
        if (got.to <= got.from && got.to + 720 > got.from) got.to += 720;
        if (got.to <= got.from && b[0]) got.to += 1440; // '오후 11시~새벽 1시'는 다음 날까지
      }) || take(TIME, (m) => (got.from = toMinutes(m.slice(1, 6), m[1] ?? partAfter(m))) !== null)
    );

    const missed = rest.match(MISSED)?.[0] ?? (got.day ? undefined : rest.match(MISSED_IF_NO_DAY)?.[0]);
    if (missed && !oddRepeat) {
      warnings.push(manyDays ? '날짜는 자세히 입력에서 정해 주세요.' : `'${missed.trim()}' 부분은 알아듣지 못했어요. 날짜와 시간은 자세히 입력에서 정해 주세요.`);
    }
  }

  const title = rest.replace(/\s+/g, ' ').trim();
  const { start, day, last, from, to, repeat } = got;
  if (start) return { type: 'event', title: title || '새 일정', start, allDay: false, repeat, warnings };
  if (from === null) {
    if (last) return { type: 'event', title: title || '새 일정', start: day ?? today, end: addDays(last, 1), allDay: true, repeat, warnings };
    return { type: 'task', title: title || '할 일', start: day ?? today, allDay: true, repeat, warnings };
  }

  let base = day ?? today;
  if (!day && addMinutes(base, from) < now) { // 이미 지난 시각이면 내일 (매주 반복이면 다음 주 같은 요일)
    if (repeat === 'none' || repeat === 'daily') base = addDays(base, 1);
    else if (repeat === 'weekly') base = addDays(base, 7);
  }
  let end = to !== null && to > from ? addMinutes(base, to) : undefined;
  if (last) {
    end = addMinutes(last, to ?? from + 60);
    warnings.push('며칠 동안 이어지는 일정으로 봤어요. 끝나는 시각은 자세히 입력에서 정해 주세요.');
  }
  return { type: 'event', title: title || '새 일정', start: addMinutes(base, from), end, allDay: false, repeat, warnings };
}
