import { beforeEach, expect, it, vi } from 'vitest';
import { LedgerStore } from '../src/ledger/ledger';
import { GoogleSheetTables, TABLE_NAMES, TABLES, type Row, type TableName } from '../src/ledger/tables';

/** 구글 시트 API를 흉내 낸 가짜 서버 */
type Sheets = Record<string, Row[]>; // 1행(제목)은 제외
let files: { id: string; name: string }[];
let books: Record<string, Sheets>;
let sheets: Sheets; // 첫 번째 파일
let header: (t: string) => Row;
let writes: any[];

const cell = (range: string) => {
  const m = range.match(/^'(.+)'!([A-Z])(\d+)/)!;
  return { name: m[1], col: m[2].charCodeAt(0) - 65, row: Number(m[3]) - 2 };
};

beforeEach(() => {
  files = [];
  books = {};
  sheets = {};
  header = (t) => [...TABLES[t as TableName]];
  writes = [];
  vi.stubGlobal('localStorage', {
    getItem: () => JSON.stringify({ access_token: 't', expires_at: Date.now() + 3600_000 }),
    removeItem: () => undefined,
  });
  vi.stubGlobal('fetch', async (input: URL, init: RequestInit) => {
    const url = new URL(input);
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    const path = decodeURIComponent(url.pathname);
    const json = (x: unknown) => new Response(JSON.stringify(x), { status: 200 });
    if (url.pathname === '/drive/v3/files') return json({ files });
    if (path.startsWith('/drive/v3/files/')) {
      files.find((f) => f.id === path.split('/').pop())!.name = body.name;
      return json({});
    }
    if (path === '/v4/spreadsheets') {
      const id = `S${files.length}`;
      files.push({ id, name: body.properties.title });
      books[id] = files.length === 1 ? sheets : {};
      for (const s of body.sheets) books[id][s.properties.title] = [];
      return json({ spreadsheetId: id });
    }
    const id = path.match(/spreadsheets\/(S\d)/)![1];
    const book = books[id];
    if (path === `/v4/spreadsheets/${id}`) {
      return json({ sheets: Object.keys(book).map((title, i) => ({ properties: { sheetId: i, title } })) });
    }
    if (path.endsWith('/values:batchGet')) {
      return json({ valueRanges: url.searchParams.getAll('ranges').map((r) => ({ values: [header(cell(r).name), ...structuredClone(book[cell(r).name])] })) });
    }
    if (path.endsWith('/values:batchUpdate')) {
      writes.push(body);
      for (const d of body.data) {
        const { name, col, row } = cell(d.range);
        d.values[0].forEach((v: string | number, i: number) => { book[name][row][col + i] = v; });
      }
      return json({});
    }
    if (path === `/v4/spreadsheets/${id}:batchUpdate`) {
      for (const r of body.requests) {
        const name = Object.keys(book)[(r.appendCells ?? (r.deleteDimension ?? r.repeatCell).range).sheetId];
        if (r.appendCells) {
          for (const row of r.appendCells.rows) {
            book[name].push(row.values.map((v: any) => v.userEnteredValue.numberValue ?? v.userEnteredValue.stringValue));
          }
        }
        if (r.deleteDimension) book[name].splice(r.deleteDimension.range.startIndex - 1, 1);
      }
      return json({});
    }
    if (path.includes('/values/')) return json({ values: book[cell(path.split('/values/')[1]).name].map((r) => [r[0]]) });
    throw new Error(`예상 못한 요청 ${path}`);
  });
});

it('시트를 한 번만 만들고, 추가·수정·삭제가 맞는 행에 적용된다', async () => {
  const t = new GoogleSheetTables();
  await t.upsert('내역', [['a', 1], ['b', 2], ['c', 3]]);
  await t.upsert('내역', [['b', 20], ['d', 4]]);
  await t.remove('내역', 'a');
  expect(sheets['내역']).toEqual([['b', 20], ['c', 3], ['d', 4]]);

  const other = new GoogleSheetTables(); // 다른 기기
  expect((await other.readAll())['내역']).toHaveLength(3);
  expect(files.map((f) => f.id)).toEqual(['S0']);
  expect(Object.keys(sheets)).toEqual(TABLE_NAMES);
  expect(writes.every((w) => w.valueInputOption === 'RAW')).toBe(true);
});

it('시트에 직접 적은 행에 id를 채워 넣는다', async () => {
  const t = new GoogleSheetTables();
  await t.readAll();
  sheets['내역'] = [['', '2026-12-01', '', '택시', 9000]];
  const id = (await t.readAll())['내역'][0][0];
  expect(id).toBeTruthy();
  expect(sheets['내역'][0][0]).toBe(id);
});

it('가계부 파일이 두 개면 한 파일로 모으고, 나머지는 이름만 바꾼다', async () => {
  const pc = new GoogleSheetTables();
  await pc.upsert('내역', [['a', 1]]);
  files.push({ id: 'S1', name: '개인 비서 가계부' }); // 폰에서 따로 만들어진 파일
  books.S1 = { 내역: [['a', 999], ['', '2026-12-28', '', '스타벅스', 5000]], 고정지출: [], 분류규칙: [], 설정: [['월예산', 100]] };

  const again = await new GoogleSheetTables().readAll();
  expect(again['내역'].map((r) => r[3] ?? r[1])).toEqual([1, '스타벅스']); // 원래 값은 덮어쓰지 않음
  expect(again['설정']).toEqual([['월예산', 100]]);
  expect(files[1].name).toBe('(합쳐짐) 개인 비서 가계부');

  await new GoogleSheetTables().remove('내역', String(again['내역'][1][0]));
  expect((await new GoogleSheetTables().readAll())['내역']).toHaveLength(1); // 지운 내역이 되살아나지 않음
});

it('제목 줄이 바뀐 표를 알려 준다', async () => {
  const t = new GoogleSheetTables();
  await t.readAll();
  expect(t.changedTables).toEqual([]);
  header = (n) => (n === '내역' ? ['날짜', '항목'] : [...TABLES[n as TableName]]);
  await t.readAll();
  expect(t.changedTables).toEqual(['내역']);
});

it('한 칸 밀려 저장된 내역을 제자리로 옮기고 합계에 넣는다', async () => {
  const A = 'd773f40c-6d61-4b34-a687-fe6c95be5f9f';
  const B = 'dd3ff03e-47e9-4b34-a687-fe6c95be5f9f';
  const F = '11111111-47e9-4b34-a687-fe6c95be5f9f';
  await new GoogleSheetTables().readAll();
  sheets['내역'] = [
    ['', A, '2026-12-28', '지출', '스타벅스', 5000, '카페·간식'],
    [crypto.randomUUID(), B, '2026-12-28', '지출', '스벅', 50000, '카페·간식', ''], // 직전 버전이 A열에 새 id를 채운 상태
  ];
  sheets['고정지출'] = [['', F, '월세', 500000, '주거·공과금', 25, '2026-11']];

  const store = new LedgerStore(new GoogleSheetTables());
  const d = await store.load('2026-12-28');
  expect(d.entries.map((e) => [e.id, e.date, e.item, e.amount, e.category])).toEqual([
    [A, '2026-12-28', '스타벅스', 5000, '카페·간식'],
    [B, '2026-12-28', '스벅', 50000, '카페·간식'],
    [`fix-${F}-2026-12`, '2026-12-25', '월세', 500000, '주거·공과금'],
  ]);
  expect(d.skipped).toEqual([]);
  expect(sheets['내역'][0]).toEqual([A, '2026-12-28', '지출', '스타벅스', 5000, '카페·간식', '', '']);
  expect(sheets['내역'][2].slice(0, 2)).toEqual([`fix-${F}-2026-12`, '2026-12-25']);

  await store.removeEntry(B);
  const again = await store.load('2026-12-28'); // 다시 읽어도 그대로이고, 중복도 없음
  expect(again.entries.map((e) => e.item)).toEqual(['스타벅스', '월세']);
});
