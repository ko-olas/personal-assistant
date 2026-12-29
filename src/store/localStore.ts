import { RRule, Frequency } from 'rrule';
import type { Item, ItemInput, Repeat, Scope } from '../types';
import type { Store } from './Store';
import { changedFields, checkSeriesDone, moveSeries, sortItems } from './Store';
import { DeletedError } from '../google/errors';
import { parseLocal, toDateStr, toLocalIso } from '../lib/date';

/** 브라우저(localStorage)에만 저장하는 저장소. 구글 연결 전 체험·오프라인용 */
interface LocalRecord extends ItemInput {
  id: string;
  /** 반복 중 삭제/개별 수정된 회차의 시작값 */
  exdates?: string[];
}

const KEY = 'pa.local.items.v1';

const FREQ: Record<Exclude<Repeat, 'none'>, Frequency> = {
  daily: RRule.DAILY,
  weekly: RRule.WEEKLY,
  monthly: RRule.MONTHLY,
  yearly: RRule.YEARLY,
};

// rrule은 UTC 기준으로 계산하므로, 로컬 시각의 '숫자'를 그대로 UTC에 담아 계산한 뒤 되돌립니다.
const toFloating = (d: Date) =>
  new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds()));
const fromFloating = (d: Date) =>
  new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds());

function uid(): string {
  return crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export class LocalStore implements Store {
  readonly kind = 'local' as const;

  private read(): LocalRecord[] {
    try {
      return JSON.parse(localStorage.getItem(KEY) || '[]');
    } catch {
      return [];
    }
  }

  private write(records: LocalRecord[]): void {
    localStorage.setItem(KEY, JSON.stringify(records));
  }

  /** 구글로 옮기기 등에 사용 */
  exportRecords(): LocalRecord[] {
    return this.read();
  }

  /** 한 항목(반복이면 원본째) 지우기 */
  drop(id: string): void {
    this.write(this.read().filter((r) => r.id !== id));
  }

  async list(from: Date, to: Date): Promise<Item[]> {
    const out: Item[] = [];
    for (const r of this.read()) {
      const s = parseLocal(r.start);
      const e = parseLocal(r.end);
      const dur = e.getTime() - s.getTime();
      if (r.repeat === 'none') {
        if (s < to && e > from) out.push({ ...r });
        continue;
      }
      const rule = new RRule({ freq: FREQ[r.repeat], dtstart: toFloating(s) });
      const occ = rule.between(toFloating(new Date(from.getTime() - dur)), toFloating(to), true);
      for (const o of occ) {
        const os = fromFloating(o);
        const oe = new Date(os.getTime() + dur);
        if (!(os < to && oe > from)) continue;
        const start = r.allDay ? toDateStr(os) : toLocalIso(os);
        if (r.exdates?.includes(start)) continue;
        const { exdates: _ex, ...base } = r;
        out.push({
          ...base,
          id: `${r.id}::${start}`,
          seriesId: r.id,
          start,
          end: r.allDay ? toDateStr(oe) : toLocalIso(oe),
        });
      }
    }
    return sortItems(out);
  }

  async create(input: ItemInput): Promise<void> {
    const records = this.read();
    records.push({ ...input, id: uid() });
    this.write(records);
  }

  async update(item: Item, next: ItemInput, scope: Scope): Promise<void> {
    const records = this.read();
    const changed = changedFields(item, next);
    const i = records.findIndex((r) => r.id === (item.seriesId ?? item.id));
    if (i < 0) throw new DeletedError('일정');
    const r = records[i];
    if (!item.seriesId) {
      records[i] = { ...r, ...changed };
    } else {
      if (scope === 'this') {
        if (r.exdates?.includes(item.start)) throw new DeletedError('일정');
        r.exdates = [...(r.exdates ?? []), item.start];
        records.push({ ...next, repeat: 'none', id: uid() });
      } else {
        // 완료 표시는 원본에 적지 않습니다 (앞으로의 회차가 모두 완료됨)
        checkSeriesDone(changed);
        const { done, ...rest } = changed;
        const moved = rest.start !== undefined ? moveSeries({ ...r, exdates: r.exdates ?? [] }, item, next) : {};
        records[i] = { ...r, ...rest, ...moved };
        this.write(records);
        if (done !== undefined) await this.update(item, { ...item, ...rest, done }, 'this');
        return;
      }
    }
    this.write(records);
  }

  async remove(item: Item, scope: Scope): Promise<void> {
    let records = this.read();
    if (!item.seriesId) {
      records = records.filter((r) => r.id !== item.id);
    } else if (scope === 'series') {
      records = records.filter((r) => r.id !== item.seriesId);
    } else {
      const r = records.find((x) => x.id === item.seriesId);
      if (r) r.exdates = [...(r.exdates ?? []), item.start];
    }
    this.write(records);
  }
}
