import type { Item, ItemInput, Scope } from '../types';
import type { StoreMode } from '../settings';
import { parseLocal, toDateStr, toLocalIso } from '../lib/date';

/**
 * 일정 저장소 공통 인터페이스.
 * 새로운 저장 방식(예: 다른 서버)을 추가할 때도 이 인터페이스만 구현하면 화면 코드는 그대로 쓸 수 있습니다.
 */
export interface Store {
  readonly kind: StoreMode;
  /** [from, to) 구간에 걸치는 항목(반복 일정은 회차별로 펼쳐서) */
  list(from: Date, to: Date): Promise<Item[]>;
  create(input: ItemInput): Promise<void>;
  /** item: 수정 전 회차, next: 수정 후 값 */
  update(item: Item, next: ItemInput, scope: Scope): Promise<void>;
  remove(item: Item, scope: Scope): Promise<void>;
}

/** 반복 전체를 수정할 때: 원본 시작을 '이 회차가 이동한 만큼' 옮기고, 길이는 새 값으로 */
export function shiftSeries(
  seriesStart: string,
  item: Item,
  next: ItemInput,
): { start: string; end: string } {
  const delta = parseLocal(next.start).getTime() - parseLocal(item.start).getTime();
  const duration = parseLocal(next.end).getTime() - parseLocal(next.start).getTime();
  const s = new Date(parseLocal(seriesStart).getTime() + delta);
  const e = new Date(s.getTime() + duration);
  return next.allDay
    ? { start: toDateStr(s), end: toDateStr(e) }
    : { start: toLocalIso(s), end: toLocalIso(e) };
}

export function sortItems(items: Item[]): Item[] {
  return items.sort((a, b) => {
    if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
    return parseLocal(a.start).getTime() - parseLocal(b.start).getTime();
  });
}
