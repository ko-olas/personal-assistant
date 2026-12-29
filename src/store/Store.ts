import type { Item, ItemInput, Repeat, Scope } from '../types';
import type { StoreMode } from '../settings';
import { addDays, parseLocal, toDateStr, toLocalIso } from '../lib/date';

/**
 * 일정 저장소 공통 인터페이스.
 * 새로운 저장 방식(예: 다른 서버)을 추가할 때도 이 인터페이스만 구현하면 화면 코드는 그대로 쓸 수 있습니다.
 */
export interface Store {
  readonly kind: StoreMode;
  /** [from, to) 구간에 걸치는 항목(반복 일정은 회차별로 펼쳐서) */
  list(from: Date, to: Date): Promise<Item[]>;
  create(input: ItemInput): Promise<void>;
  /** item: 수정 전 회차, next: 수정 후 값. 둘을 비교해 바뀐 것만 저장합니다 */
  update(item: Item, next: ItemInput, scope: Scope): Promise<void>;
  remove(item: Item, scope: Scope): Promise<void>;
}

/** 사용자가 바꾼 필드만. 오래된 화면의 나머지 값이 다른 기기에서 고친 내용을 덮지 않게 합니다 */
export function changedFields(item: Item, next: ItemInput): Partial<ItemInput> {
  const out: Partial<ItemInput> = {};
  const put = <K extends keyof ItemInput>(k: K) => (out[k] = next[k]);
  for (const k of ['type', 'title', 'done', 'repeat'] as const) if (item[k] !== next[k]) put(k);
  for (const k of ['location', 'memo', 'color'] as const) if ((item[k] ?? '') !== (next[k] ?? '')) put(k);
  if (JSON.stringify(item.reminders) !== JSON.stringify(next.reminders)) put('reminders');
  if (item.start !== next.start || item.end !== next.end || item.allDay !== next.allDay) {
    // 시작만 보내면 다른 기기에서 옮긴 끝과 어긋날 수 있어 함께 보냅니다
    put('start');
    put('end');
    put('allDay');
  }
  return out;
}

export interface Series {
  start: string;
  allDay: boolean;
  repeat: Repeat;
  /** 빼 둔 회차의 시작값 */
  exdates: string[];
  /** 요일·날짜 지정처럼 시작 날짜만 옮겨서는 따라오지 않는 규칙이 있음 */
  complex?: boolean;
}

const DAY = 86_400_000;
const daysBetween = (a: Date, b: Date) => Math.round((Date.UTC(b.getFullYear(), b.getMonth(), b.getDate()) - Date.UTC(a.getFullYear(), a.getMonth(), a.getDate())) / DAY);
const timeOf = (s: string) => (s.includes('T') ? toLocalIso(parseLocal(s)).slice(10) : '');

/**
 * 반복 전체를 옮길 때 원본의 새 시작·끝과 빼 둔 회차.
 * 고른 회차(item)가 next의 날짜와 시각이 되도록 원본을 옮깁니다. 매월·매년은 일수가 아니라 달·해 수와 고른 날짜로 맞춥니다.
 * 정확히 옮길 수 없으면 잘못 저장하지 않고 오류를 냅니다.
 */
export function moveSeries(series: Series, item: Item, next: ItemInput): { start: string; end: string; exdates: string[] } {
  const from = parseLocal(item.start);
  const to = parseLocal(next.start);
  const master = parseLocal(series.start);
  const days = daysBetween(from, to);
  const { repeat } = series;
  const newRepeat = next.repeat !== item.repeat && next.repeat !== repeat;
  const mapped = (d: Date): Date | null => {
    if (!days) return d;
    if (!newRepeat && (repeat === 'monthly' || repeat === 'yearly')) {
      const months = (to.getFullYear() - from.getFullYear()) * 12 + to.getMonth() - from.getMonth();
      const r = new Date(d.getFullYear(), d.getMonth() + months, to.getDate());
      return r.getDate() === to.getDate() ? r : null; // 31일이 없는 달 등
    }
    return addDays(d, days);
  };

  if (days) {
    if (newRepeat && daysBetween(master, from)) {
      throw new Error('반복 방식과 날짜를 한꺼번에 바꾸면 날짜가 어긋날 수 있어 저장하지 않았어요. 하나씩 바꿔서 저장해 주세요.');
    }
    const wholeWeeks = repeat === 'weekly' && days % 7 === 0;
    if (!newRepeat && (repeat === 'none' || (series.complex && !wholeWeeks))) {
      throw new Error('요일이나 날짜를 따로 정한 반복이라 날짜를 옮기면 어긋날 수 있어 저장하지 않았어요. 구글 캘린더에서 옮겨 주세요.');
    }
    const onRule =
      wholeWeeks ||
      repeat === 'daily' ||
      (repeat === 'weekly' && daysBetween(master, from) % 7 === 0) ||
      (repeat === 'monthly' && master.getDate() === from.getDate()) ||
      (repeat === 'yearly' && master.getDate() === from.getDate() && master.getMonth() === from.getMonth());
    if (!newRepeat && !onRule) {
      throw new Error('이 회차는 따로 옮겨 둔 것이라 반복 전체의 날짜를 정할 수 없어 저장하지 않았어요. 옮기지 않은 다른 회차에서 바꿔 주세요.');
    }
  }
  const s = mapped(master);
  if (!s) {
    throw new Error(`반복이 시작된 달에는 ${to.getDate()}일이 없어 저장하지 않았어요. 다른 날짜를 고르거나 새 반복 일정으로 추가해 주세요.`);
  }

  const timed = item.start !== next.start || item.allDay !== next.allDay;
  const time = next.allDay ? '' : timed ? timeOf(next.start) : timeOf(series.start);
  const start = toDateStr(s) + time;
  const length = parseLocal(next.end).getTime() - to.getTime();
  const end = next.allDay
    ? toDateStr(addDays(s, Math.max(1, daysBetween(to, parseLocal(next.end)))))
    : toLocalIso(new Date(parseLocal(start).getTime() + length));
  const exdates = series.exdates
    .filter((x) => timeOf(x) === timeOf(series.start)) // 시각이 다르면 실제로 빠진 회차가 아닙니다
    .flatMap((x) => {
      const d = mapped(parseLocal(x));
      return d ? [toDateStr(d) + time] : [];
    });
  return { start, end, exdates };
}

/** 반복 전체 수정에서 완료 표시는 고른 회차에만 적용합니다. 회차가 바뀌는 수정과는 함께 할 수 없습니다 */
export function checkSeriesDone(changed: Partial<ItemInput>): void {
  if (changed.done !== undefined && (changed.start !== undefined || changed.repeat !== undefined)) {
    throw new Error('완료 표시는 반복 전체의 날짜·시각·반복 방식과 한꺼번에 바꿀 수 없어 저장하지 않았어요. 따로 저장해 주세요.');
  }
}

export function sortItems(items: Item[]): Item[] {
  return items.sort((a, b) => {
    if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
    return parseLocal(a.start).getTime() - parseLocal(b.start).getTime();
  });
}
