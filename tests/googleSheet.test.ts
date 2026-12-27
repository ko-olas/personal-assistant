import { beforeEach, expect, it, vi } from 'vitest';
import { GoogleSheetTables, TABLE_NAMES, type Row } from '../src/ledger/tables';

/** 구글 시트 API를 흉내 낸 가짜 서버 */
let files: string[];
let sheets: Record<string, Row[]>; // 1행(제목)은 제외
let writes: any[];

const cell = (range: string) => {
  const m = range.match(/^'(.+)'!A(\d+)/)!;
  return { name: m[1], row: Number(m[2]) - 2 };
};

beforeEach(() => {
  files = [];
  sheets = {};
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
    if (url.pathname === '/drive/v3/files') return json({ files: files.map((id) => ({ id })) });
    if (path === '/v4/spreadsheets') {
      files.push('S');
      for (const s of body.sheets) sheets[s.properties.title] = [];
      return json({ spreadsheetId: 'S' });
    }
    if (path === '/v4/spreadsheets/S') {
      return json({ sheets: Object.keys(sheets).map((title, i) => ({ properties: { sheetId: i, title } })) });
    }
    if (path.endsWith('/values:batchGet')) {
      return json({ valueRanges: url.searchParams.getAll('ranges').map((r) => ({ values: structuredClone(sheets[cell(r).name]) })) });
    }
    if (path.endsWith('/values:batchUpdate')) {
      writes.push(body);
      for (const d of body.data) {
        const { name, row } = cell(d.range);
        d.values[0].forEach((v: string | number, i: number) => { sheets[name][row][i] = v; });
      }
      return json({});
    }
    if (path.endsWith(':append')) {
      writes.push({ valueInputOption: url.searchParams.get('valueInputOption') });
      sheets[path.match(/'(.+)'/)![1]].push(...body.values);
      return json({});
    }
    if (path === '/v4/spreadsheets/S:batchUpdate') {
      for (const r of body.requests) {
        const { sheetId, startIndex } = r.deleteDimension.range;
        sheets[Object.keys(sheets)[sheetId]].splice(startIndex - 1, 1);
      }
      return json({});
    }
    if (path.includes('/values/')) return json({ values: sheets[cell(path.split('/values/')[1]).name].map((r) => [r[0]]) });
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
  expect(files).toEqual(['S']);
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
