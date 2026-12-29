import { describe, expect, it } from 'vitest';
import { classify, EXPENSE_CATEGORIES, INCOME_CATEGORIES, parseAmount, splitLine } from '../src/ledger/classify';
import { copyTables, dueFixed, LedgerStore, parseTables, type Fixed } from '../src/ledger/ledger';
import type { AllRows, Row, RowEdit, TableBackend, TableName } from '../src/ledger/tables';

class MemoryTables implements TableBackend {
  rows: AllRows = { 내역: [], 고정지출: [], 분류규칙: [], 설정: [] };
  async readAll() {
    return structuredClone(this.rows);
  }
  async upsert(t: TableName, rows: Row[]) {
    for (const r of rows) {
      const i = this.rows[t].findIndex((x) => x[0] === r[0]);
      if (i >= 0) this.rows[t][i] = r;
      else this.rows[t].push(r);
    }
  }
  async patch(t: TableName, edits: RowEdit[]) {
    const missing: string[] = [];
    for (const { key, cells } of edits) {
      const row = this.rows[t].find((x) => x[0] === key);
      if (row) Object.entries(cells).forEach(([c, v]) => (row[Number(c)] = v));
      else missing.push(key);
    }
    return missing;
  }
  async remove(t: TableName, key: string) {
    this.rows[t] = this.rows[t].filter((r) => r[0] !== key);
  }
}

describe('자동 분류', () => {
  it.each([
    ['스타벅스 아메리카노', '카페·간식'], ['점심 김치찌개', '식비'], ['택시', '교통'], ['넷플릭스', '통신·구독'],
    ['이자카야', '식비'], ['자동차보험', '보험·금융'], ['다이소', '생활용품'], ['월급', '급여'], ['월세', '주거·공과금'],
    ['책', '교육'], ['산책 간식', '카페·간식'], ['감기 약', '의료·건강'], ['계약금', '기타'], ['알 수 없는 것', '기타'],
    ['부모님 용돈', '경조사·선물'], ['CGV 영화', '문화·여가'], ['', '기타'],
  ])('%s → %s', (item, want) => expect(classify(item)).toBe(want));

  it('고쳐 준 분류를 기억하고, 비슷한 항목에도 적용한다', () => {
    const learned = { 하늘상회: '식비', 스타벅스: '경조사·선물' };
    expect(classify('하늘 상회', learned)).toBe('식비');
    expect(classify('하늘상회 저녁거리', learned)).toBe('식비');
    expect(classify('스타벅스', learned)).toBe('경조사·선물');
  });

  it('객체 기본 속성 이름에도 안전하다', () => expect(classify('constructor')).toBe('기타'));
  it('수입과 지출 분류 이름은 겹치지 않는다', () =>
    expect(EXPENSE_CATEGORIES.filter((c) => INCOME_CATEGORIES.includes(c))).toEqual([]));
});

describe('금액 읽기', () => {
  it.each([
    ['4500', 4500], ['4,500원', 4500], ['3만', 30000], ['1.5만', 15000], ['3만5천', 35000], ['1만2500', 12500],
    ['300만원', 3000000], ['0', null], ['', null], ['abc', null], ['원', null],
  ])('%s', (t, n) => expect(parseAmount(t)).toBe(n));

  it('한 칸에 같이 쓴 경우', () => {
    expect(splitLine('커피 4500')).toEqual({ item: '커피', amount: 4500 });
    expect(splitLine('아이폰 15 1,500,000원')).toEqual({ item: '아이폰 15', amount: 1500000 });
    expect(splitLine('커피')).toBeNull();
  });
});

describe('고정 지출', () => {
  const rent: Fixed = { id: 'r', item: '월세', amount: 500000, category: '주거·공과금', day: 31, lastMonth: '2026-10' };
  const base = { entries: [], rules: {}, budget: 0, skipped: [] };

  it('빠진 달을 채우고, 짧은 달은 말일로 맞춘다', () => {
    const r = dueFixed({ ...base, fixed: [rent] }, '2026-12-31');
    expect(r.entries.map((e) => e.date)).toEqual(['2026-11-30', '2026-12-31']);
    expect(r.fixed[0].lastMonth).toBe('2026-12');
  });
  it('날짜가 안 됐으면 등록하지 않는다', () => {
    const r = dueFixed({ ...base, fixed: [{ ...rent, lastMonth: '2026-11' }] }, '2026-12-30');
    expect(r).toEqual({ entries: [], fixed: [] });
  });
  it('여러 번 열어도 한 번만 등록되고, 지운 내역은 되살아나지 않는다', async () => {
    const t = new MemoryTables();
    const s = new LedgerStore(t);
    await s.saveFixed({ ...rent, day: 5, lastMonth: '2026-11' });
    await Promise.all([s.load('2026-12-28'), s.load('2026-12-28')]);
    const d = await s.load('2026-12-28');
    expect(d.entries).toHaveLength(1);
    await s.removeEntry(d.entries[0].id);
    expect((await s.load('2026-12-28')).entries).toHaveLength(0);
  });
});

it('시트에서 직접 고친 값도 읽는다', () => {
  const d = parseTables({
    내역: [
      ['a', '2026. 12. 3', '', '택시', '12,000', '', ''],
      ['a', '2026-12-03', '지출', '택시', 12000, '교통', ''],
      ['b', '날짜아님', '', 'x', 1, '', ''],
      [],
      ['c', 46384, '', '스타벅스', 5000, '', ''], // 시트가 날짜로 인식한 칸
      ['d', '', '', '날짜 없는 커피', 5000, '', ''],
    ],
    고정지출: [], 분류규칙: [], 설정: [['월예산', 1000000]],
  });
  expect(d.entries).toEqual([
    { id: 'a', date: '2026-12-03', item: '택시', amount: 12000, category: '교통', memo: '' },
    { id: 'c', date: '2026-12-28', item: '스타벅스', amount: 5000, category: '카페·간식', memo: '' },
  ]);
  expect(d.skipped).toEqual(['x', '날짜 없는 커피']);
  expect(d.budget).toBe(1000000);
});

describe('기기의 가계부를 시트로 옮기기', () => {
  it('시트에 이미 있는 내역은 건너뛰고, 옮긴 표를 하나씩 알린다', async () => {
    const phone = new MemoryTables();
    const sheet = new MemoryTables();
    phone.rows = { 내역: [['a', '예전'], ['b', '새것']], 고정지출: [['f', '예전']], 분류규칙: [['커피', '식비']], 설정: [['월예산', 1]] };
    sheet.rows = { 내역: [['a', '시트에서 고침']], 고정지출: [['f', '시트에서 고침']], 분류규칙: [], 설정: [['월예산', 100]] };
    const done: string[] = [];
    expect(await copyTables(phone, sheet, true, (t) => done.push(t))).toBe(2);
    expect(sheet.rows).toEqual({
      내역: [['a', '시트에서 고침'], ['b', '새것']], 고정지출: [['f', '시트에서 고침']], 분류규칙: [['커피', '식비']], 설정: [['월예산', 100]],
    });
    expect(done).toEqual(['내역', '고정지출', '분류규칙', '설정']);
  });
});
