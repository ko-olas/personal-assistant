import { classify, isIncome, normalize } from './classify';
import { TABLE_NAMES, type AllRows, type Row, type TableBackend } from './tables';
import { toDateStr } from '../lib/date';

export interface Entry {
  id: string;
  /** 'YYYY-MM-DD' */
  date: string;
  item: string;
  amount: number;
  category: string;
  memo: string;
}

export interface Fixed {
  id: string;
  item: string;
  amount: number;
  category: string;
  /** 매월 며칠 (말일보다 크면 그 달의 말일) */
  day: number;
  /** 마지막으로 자동 등록한 달 'YYYY-MM' */
  lastMonth: string;
}

export interface LedgerData {
  entries: Entry[];
  fixed: Fixed[];
  rules: Record<string, string>;
  budget: number;
  /** 시트에 있지만 날짜나 금액을 읽지 못해 화면에서 빠진 항목 이름 */
  skipped: string[];
}

export const newId = () => crypto.randomUUID();

/** '2026-12-28', '2026. 12. 28', '2026/12/28' → 'YYYY-MM-DD'. 날짜가 아니면 '' */
function toDate(v: unknown): string {
  // 시트에 직접 적은 날짜는 1899-12-30부터 센 날짜 수로 옵니다
  if (typeof v === 'number') return v > 30_000 && v < 80_000 ? toDateStr(new Date(1899, 11, 30 + Math.floor(v))) : '';
  const m = String(v ?? '').match(/(\d{4})\D+(\d{1,2})\D+(\d{1,2})/);
  return m ? `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` : '';
}
const toNum = (v: unknown) => Number(String(v ?? '').replace(/[^\d.-]/g, '')) || 0;
const str = (v: unknown) => String(v ?? '');

const entryRow = (e: Entry): Row => [
  e.id, e.date, isIncome(e.category) ? '수입' : '지출', e.item, e.amount, e.category, e.memo,
];
const fixedRow = (f: Fixed): Row => [f.id, f.item, f.amount, f.category, f.day, f.lastMonth];

export function parseTables(all: AllRows): LedgerData {
  const rules = Object.fromEntries(all.분류규칙.map((r) => [normalize(str(r[0])), str(r[1])]));
  const seen = new Set<string>();
  const entries: Entry[] = [];
  const skipped: string[] = [];
  for (const r of all.내역) {
    const e: Entry = {
      id: str(r[0]), date: toDate(r[1]), item: str(r[3]), amount: toNum(r[4]),
      category: str(r[5]) || classify(str(r[3]), rules), memo: str(r[6]),
    };
    if (!e.date || !e.amount) {
      if (e.item || e.amount) skipped.push(e.item || '(이름 없음)');
      continue;
    }
    if (!e.id || seen.has(e.id)) continue; // 두 기기가 동시에 등록한 중복 제거
    seen.add(e.id);
    entries.push(e);
  }
  const fixed = all.고정지출.map((r): Fixed => ({
    id: str(r[0]), item: str(r[1]), amount: toNum(r[2]), category: str(r[3]) || classify(str(r[1]), rules),
    day: Math.min(31, Math.max(1, toNum(r[4]) || 1)), lastMonth: str(r[5]),
  })).filter((f) => f.id && f.item);
  return { entries, fixed, rules, skipped, budget: toNum(all.설정.find((r) => r[0] === '월예산')?.[1]) };
}

/** 'YYYY-MM'에 n개월 더하기 */
export function addMonths(ym: string, n: number): string {
  const [y, m] = ym.split('-').map(Number);
  return toDateStr(new Date(y, m - 1 + n, 1)).slice(0, 7);
}

/** 납부일이 지난 고정지출을 내역으로 만듭니다. 오래 안 열었으면 빠진 달도 모두 채웁니다. */
export function dueFixed(data: LedgerData, today: string): { entries: Entry[]; fixed: Fixed[] } {
  const entries: Entry[] = [];
  const fixed: Fixed[] = [];
  const thisMonth = today.slice(0, 7);
  const known = new Set(data.entries.map((e) => e.id));
  for (const f of data.fixed) {
    let last = /^\d{4}-\d{2}$/.test(f.lastMonth) ? f.lastMonth : addMonths(thisMonth, -1);
    const before = last;
    for (let ym = addMonths(last, 1); ym <= thisMonth; ym = addMonths(ym, 1)) {
      const [y, m] = ym.split('-').map(Number);
      const day = Math.min(f.day, new Date(y, m, 0).getDate());
      const date = `${ym}-${String(day).padStart(2, '0')}`;
      if (date > today) break;
      const id = `fix-${f.id}-${ym}`;
      if (!known.has(id)) {
        entries.push({ id, date, item: f.item, amount: f.amount, category: f.category, memo: '고정 지출' });
      }
      last = ym;
    }
    if (last !== before) fixed.push({ ...f, lastMonth: last });
  }
  return { entries, fixed };
}

export class LedgerStore {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private tables: TableBackend) {}

  /** 읽기·쓰기를 순서대로 처리해 서로 겹치지 않게 합니다 */
  private run<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.queue.then(fn, fn);
    this.queue = p.catch(() => undefined);
    return p;
  }

  load(today = toDateStr(new Date())): Promise<LedgerData> {
    return this.run(async () => {
      const data = parseTables(await this.tables.readAll());
      const due = dueFixed(data, today);
      // 내역을 먼저 저장해야 중간에 끊겨도 다음에 다시 시도합니다 (id가 같아 중복되지 않음)
      if (due.entries.length) await this.tables.upsert('내역', due.entries.map(entryRow));
      if (due.fixed.length) await this.tables.upsert('고정지출', due.fixed.map(fixedRow));
      return {
        ...data,
        entries: [...data.entries, ...due.entries],
        fixed: data.fixed.map((f) => due.fixed.find((x) => x.id === f.id) ?? f),
      };
    });
  }

  saveEntry = (e: Entry) => this.run(() => this.tables.upsert('내역', [entryRow(e)]));
  removeEntry = (id: string) => this.run(() => this.tables.remove('내역', id));
  saveFixed = (f: Fixed) => this.run(() => this.tables.upsert('고정지출', [fixedRow(f)]));
  removeFixed = (id: string) => this.run(() => this.tables.remove('고정지출', id));
  learn = (item: string, category: string) =>
    this.run(() => this.tables.upsert('분류규칙', [[normalize(item), category]]));
  setBudget = (n: number) => this.run(() => this.tables.upsert('설정', [['월예산', n]]));
}

/** 기기에만 있던 가계부를 구글 시트로 복사. 옮긴 내역 수를 돌려줍니다. */
export async function copyTables(from: TableBackend, to: TableBackend): Promise<number> {
  const all = await from.readAll();
  for (const t of TABLE_NAMES) if (all[t].length) await to.upsert(t, all[t]);
  return all.내역.length;
}
