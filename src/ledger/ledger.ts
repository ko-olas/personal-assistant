import { classify, isIncome, normalize, readMoney } from './classify';
import { DeletedError } from '../google/errors';
import { TABLE_NAMES, TABLES, type AllRows, type Row, type TableBackend, type TableName } from './tables';
import { toDateStr } from '../lib/date';

export interface Entry {
  id: string;
  /** 'YYYY-MM-DD' */
  date: string;
  item: string;
  amount: number;
  category: string;
  memo: string;
  /** 시트의 '구분' 열이 분류와 어긋날 때만 있음 (구분을 따름) */
  income?: boolean;
}

export const isIncomeEntry = (e: Pick<Entry, 'category' | 'income'>) => e.income ?? isIncome(e.category);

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
  e.id, e.date, isIncomeEntry(e) ? '수입' : '지출', e.item, e.amount, e.category, e.memo,
];
const fixedRow = (f: Fixed): Row => [f.id, f.item, f.amount, f.category, f.day, f.lastMonth];

/** 두 행을 비교해 달라진 칸만 */
function changedCells(before: Row, after: Row): Record<number, string | number> {
  return Object.fromEntries(after.flatMap((v, i) => (v === before[i] ? [] : [[i, v]])));
}

export function parseTables(all: AllRows): LedgerData {
  const rules = Object.fromEntries(all.분류규칙.map((r) => [normalize(str(r[0])), str(r[1])]));
  const seen = new Set<string>();
  const entries: Entry[] = [];
  const skipped: string[] = [];
  for (const r of all.내역) {
    const kind = str(r[2]).trim();
    const income = kind === '수입' ? true : kind === '지출' ? false : undefined;
    let category = str(r[5]) || classify(str(r[3]), rules);
    let differs = income !== undefined && income !== isIncome(category);
    if (differs && !str(r[5])) {
      category = income ? '기타수입' : '기타'; // 분류가 비어 있으면 구분에 맞춰 짐작
      differs = false;
    }
    const e: Entry = {
      id: str(r[0]), date: toDate(r[1]), item: str(r[3]), amount: readMoney(r[4]) ?? 0,
      category, memo: str(r[6]), ...(differs ? { income } : {}),
    };
    if (!e.date || !e.amount) {
      if (e.item || str(r[4]).trim()) skipped.push(e.item || '(이름 없음)');
      continue;
    }
    if (!e.id || seen.has(e.id)) continue; // 두 기기가 동시에 등록한 중복 제거
    seen.add(e.id);
    entries.push(e);
  }
  const fixed = all.고정지출.map((r): Fixed => ({
    id: str(r[0]), item: str(r[1]), amount: readMoney(r[2]) ?? 0, category: str(r[3]) || classify(str(r[1]), rules),
    day: Math.min(31, Math.max(1, toNum(r[4]) || 1)), lastMonth: str(r[5]),
  })).filter((f) => f.id && f.item);
  for (const f of fixed) if (!f.amount) skipped.push(`고정 지출 ${f.item}`);
  const limit = all.설정.find((r) => r[0] === '월예산')?.[1];
  const budget = readMoney(limit) ?? 0;
  if (!budget && !['', '0'].includes(str(limit).trim())) skipped.push('한 달 예산');
  return { entries, fixed, rules, skipped, budget };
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
    if (!f.amount) continue; // 금액을 읽지 못한 것은 고칠 때까지 등록하지 않음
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

/** 그 달에 같은 이름의 고정 지출이 이미 내역으로 등록되어 있는지 */
export const hasFixedEntry = (data: LedgerData, item: string, month: string): boolean =>
  !!item.trim() &&
  data.entries.some((e) => e.id.startsWith('fix-') && e.date.startsWith(month) && normalize(e.item) === normalize(item));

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
      // 등록한 달만 적습니다 (시트에 적힌 다른 칸은 그대로)
      await this.tables.patch('고정지출', due.fixed.map((f) => ({ key: f.id, cells: { 5: f.lastMonth } })));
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

  /** 내역 수정: 사용자가 바꾼 칸만 적습니다. 다른 곳에서 이미 지웠으면 되살리지 않고 DeletedError */
  editEntry = (before: Entry, after: Entry) =>
    this.edit('내역', before.id, entryRow(before), entryRow(before.category === after.category ? after : { ...after, income: undefined }));
  /** 고정 지출 수정: 마지막 등록 월은 그대로 두므로 이번 달에 또 등록되지 않습니다 */
  editFixed = (before: Fixed, after: Fixed) =>
    this.edit('고정지출', before.id, fixedRow(before), fixedRow({ ...after, lastMonth: before.lastMonth }));

  private edit(table: TableName, key: string, before: Row, after: Row): Promise<void> {
    return this.run(async () => {
      const missing = await this.tables.patch(table, [{ key, cells: changedCells(before, after) }]);
      if (missing.length) throw new DeletedError(table === '내역' ? '내역' : '고정 지출');
    });
  }

  removeFixed = (id: string) => this.run(() => this.tables.remove('고정지출', id));
  learn = (item: string, category: string) =>
    this.run(() => this.tables.upsert('분류규칙', [[normalize(item), category]]));
  setBudget = (n: number) => this.run(() => this.tables.upsert('설정', [['월예산', n]]));
}

/**
 * 기기에만 있던 가계부를 구글 시트로 복사. 옮긴 내역 수를 돌려줍니다.
 * 시트에 이미 있는 내역과 고정 지출은 전에 옮긴 것이라 건너뜁니다 (그 뒤 시트에서 고친 내용을 덮지 않음).
 * keepExisting: 시트에 이미 있는 예산과 분류 규칙도 덮어쓰지 않습니다.
 * onDone: 표 하나를 다 옮길 때마다 부릅니다.
 */
export async function copyTables(
  from: TableBackend,
  to: TableBackend,
  keepExisting = false,
  onDone?: (t: TableName) => void,
): Promise<number> {
  const all = await from.readAll();
  const have = await to.readAll();
  for (const t of TABLE_NAMES) {
    const skip = keepExisting || TABLES[t][0] === 'id' ? new Set(have[t].map((r) => String(r[0]))) : new Set<string>();
    const rows = all[t].filter((r) => !skip.has(String(r[0])));
    if (rows.length) await to.upsert(t, rows);
    onDone?.(t);
  }
  return all.내역.length;
}
