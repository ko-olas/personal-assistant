import { beforeEach, describe, expect, it, vi } from 'vitest';
import { failText } from '../src/google/errors';
import { gapi } from '../src/google/api';
import { LedgerStore, parseTables, type LedgerData } from '../src/ledger/ledger';
import * as ledger from '../src/ledger/ledger';
import { GoogleSheetTables, LocalTables } from '../src/ledger/tables';
import { TIME_ZONE } from '../src/lib/date';
import { GoogleStore, LocalStore } from '../src/store';
import type { Item } from '../src/types';

/** 사용자 관점 점검에서 재현된 문제 (웹 모드, 가짜 구글 서버) */
const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status });
let storage: Record<string, string>;
let sent: { method: string; url: string; body: any }[];
let respond: (r: (typeof sent)[number], init: RequestInit) => Response | Promise<Response>;

beforeEach(() => {
  vi.useRealTimers();
  storage = { 'pa.google.token.v1': JSON.stringify({ access_token: 't', expires_at: Date.now() + 3600_000 }) };
  sent = [];
  respond = () => json({});
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => storage[k] ?? null,
    setItem: (k: string, v: string) => (storage[k] = v),
    removeItem: (k: string) => delete storage[k],
  });
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal('window', {});
  vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
    const r = { method: init.method!, url: decodeURIComponent(String(url)), body: init.body && JSON.parse(String(init.body)) };
    sent.push(r);
    return respond(r, init);
  });
});

const base: Item = {
  id: 'x', type: 'task', title: '약 먹기', allDay: true, start: '2026-12-25', end: '2026-12-26',
  reminders: [180], done: false, repeat: 'none',
};
const occ = (over: Partial<Item> = {}): Item => ({ ...base, id: 'm_1', seriesId: 'm', repeat: 'daily', ...over });
const master = (over: object = {}) => ({
  id: 'm', summary: '☐ 약 먹기', start: { date: '2026-12-01' }, end: { date: '2026-12-02' }, recurrence: ['RRULE:FREQ=DAILY'],
  extendedProperties: { private: { paType: 'task', paDone: '0' } }, ...over,
});
const patches = () => sent.filter((r) => r.method === 'PATCH');

describe('구글 일정: 바꾼 것만 저장', () => {
  it('하나만 바꾸면 그 필드만 보낸다', async () => {
    const ev = { ...base, type: 'event' as const };
    await new GoogleStore('c').update(ev, { ...ev, memo: '새 메모' }, 'this');
    expect(patches()[0].body).toEqual({ description: '새 메모' });
    await new GoogleStore('c').update(ev, { ...ev, allDay: false, start: '2026-12-25T09:00:00', end: '2026-12-25T10:00:00' }, 'this');
    expect(patches()[1].body).toEqual({
      start: { dateTime: '2026-12-25T09:00:00', timeZone: TIME_ZONE, date: null },
      end: { dateTime: '2026-12-25T10:00:00', timeZone: TIME_ZONE, date: null },
    });
  });

  it('완료 체크는 다른 기기에서 고친 제목에 접두어만 바꾼다', async () => {
    respond = (r) => json(r.method === 'GET' ? master({ id: 'x', summary: '☐ 약 두 알 먹기' }) : {});
    await new GoogleStore('c').update(base, { ...base, done: true }, 'this');
    expect(patches()[0].body).toEqual({
      summary: '✔ 약 두 알 먹기', extendedProperties: { private: { paType: 'task', paDone: '1' } },
    });
  });

  it('제목만 바꾸면 다른 기기에서 한 완료 표시를 되돌리지 않는다', async () => {
    respond = (r) => json(r.method === 'GET'
      ? master({ id: 'x', summary: '✔ 약 먹기', extendedProperties: { private: { paType: 'task', paDone: '1' } } }) : {});
    await new GoogleStore('c').update(base, { ...base, title: '물약 먹기' }, 'this');
    expect(patches()[0].body.summary).toBe('✔ 물약 먹기');
  });

  it('일정에서 완료 값만 바뀌어도 구글의 제목을 지우지 않는다', async () => {
    const own = { summary: '엄마 생신', extendedProperties: { private: { paType: 'event' } } };
    respond = (r) => json(r.method === 'GET' ? own : {});
    const ev = { ...base, type: 'event' as const, title: '엄마 생신' };
    await new GoogleStore('c').update(ev, { ...ev, done: true }, 'this');
    expect(patches()).toHaveLength(1);
    expect(patches()[0].body.summary).toBe('엄마 생신');
  });

  it('반복 일정을 완료한 할 일로 바꿔 전체 저장해도 그 회차의 제목이 남는다', async () => {
    const own = master({ summary: '분리수거', extendedProperties: { private: { paType: 'event' } } });
    respond = (r) => json(r.method === 'GET' ? own : {});
    const ev = occ({ type: 'event', title: '분리수거' });
    await new GoogleStore('c').update(ev, { ...ev, type: 'task', done: true }, 'series');
    expect(patches()).toHaveLength(2);
    for (const p of patches()) expect(p.body.summary).toContain('분리수거');
  });

  it('다른 기기에서 할 일로 바꾼 뒤 제목만 고쳐도 ☐가 남는다', async () => {
    respond = (r) => json(r.method === 'GET' ? master({ id: 'x' }) : {});
    const ev = { ...base, type: 'event' as const };
    await new GoogleStore('c').update(ev, { ...ev, title: '물약 먹기' }, 'this');
    expect(patches()[0].body.summary).toBe('☐ 물약 먹기');
  });

  it('일정에 반복을 켜면 구글에 있는 시각을 그대로 쓴다', async () => {
    const start = { dateTime: '2026-12-25T11:00:00+09:00', timeZone: 'Asia/Seoul' };
    respond = (r) => json(r.method === 'GET' ? { start, end: start } : {});
    const ev = { ...base, type: 'event' as const, allDay: false, start: '2026-12-25T09:00:00', end: '2026-12-25T10:00:00' };
    await new GoogleStore('c').update(ev, { ...ev, repeat: 'weekly' }, 'this');
    expect(patches()[0].body).toEqual({ recurrence: ['RRULE:FREQ=WEEKLY'], start, end: start });
  });

  it.each([
    ['취소됨 상태로 응답', () => json({ status: 'cancelled' })],
    ['404', () => json({ error: { message: 'Not Found' } }, 404)],
  ])('다른 곳에서 지운 일정(%s)은 저장했다고 하지 않는다', async (_n, answer) => {
    respond = answer;
    const e = await new GoogleStore('c').update(base, { ...base, memo: 'a' }, 'this').catch((x) => x);
    expect(failText(e)).toContain('다른 곳에서 이미 지운 일정');
  });
});

describe('구글 일정: 반복 전체', () => {
  it('완료된 회차에서 고쳐도 원본은 완료되지 않는다', async () => {
    respond = (r) => json(r.method === 'GET' ? master() : {});
    const done = occ({ done: true });
    await new GoogleStore('c').update(done, { ...done, title: '물약 먹기' }, 'series');
    expect(patches()).toHaveLength(1);
    expect(patches()[0].body).toEqual({
      summary: '☐ 물약 먹기', extendedProperties: { private: { paType: 'task', paDone: '0' } },
    });
  });

  it('함께 바꾼 완료 표시는 그 회차에만 저장한다', async () => {
    respond = (r) => json(r.method === 'GET' ? master() : {});
    await new GoogleStore('c').update(occ(), { ...occ(), memo: '식후', done: true }, 'series');
    expect(patches().map((r) => [r.url.split('/').pop(), r.body.description, r.body.summary])).toEqual([
      ['m', '식후', undefined], ['m_1', undefined, '✔ 약 먹기'],
    ]);
  });

  const move = async (repeat: Item['repeat'], first: string, recurrence: string[], from: string, to: string) => {
    respond = (r) => json(r.method === 'GET' ? master({ start: { date: first }, recurrence }) : {});
    const next = (d: string) => new Date(Date.parse(d) + 86_400_000).toISOString().slice(0, 10);
    const o = occ({ repeat, start: from, end: next(from) });
    await new GoogleStore('c').update(o, { ...o, start: to, end: next(to) }, 'series');
    const { start, end, recurrence: rec } = patches().at(-1)!.body;
    return [start.date, end.date, rec];
  };

  it('매월 25일의 12/25 회차를 1/4로 옮기면 매월 4일이 되고, 뺀 회차도 같은 순서로 옮긴다', async () => {
    expect(await move('monthly', '2026-10-25', ['RRULE:FREQ=MONTHLY', 'EXDATE;VALUE=DATE:20261125'], '2026-12-25', '2027-01-04'))
      .toEqual(['2026-11-04', '2026-11-05', ['RRULE:FREQ=MONTHLY', 'EXDATE;VALUE=DATE:20261204']]);
  });
  it('매월 1일 → 31일: 31일이 없는 달의 뺀 회차는 필요 없어진다', async () => {
    expect(await move('monthly', '2026-10-01', ['RRULE:FREQ=MONTHLY', 'EXDATE;VALUE=DATE:20261101,20270101'], '2026-12-01', '2026-12-31'))
      .toEqual(['2026-10-31', '2026-11-01', ['RRULE:FREQ=MONTHLY', 'EXDATE;VALUE=DATE:20270131']]);
  });
  it('매년 12/25를 다음 해 1/4로', async () => {
    expect((await move('yearly', '2024-12-25', ['RRULE:FREQ=YEARLY'], '2026-12-25', '2027-01-04'))[0]).toBe('2025-01-04');
  });
  it.each([
    ['시작 달에 그 날이 없음', 'monthly', '2026-11-25', ['RRULE:FREQ=MONTHLY'], '2026-12-25', '2026-12-31'],
    ['요일을 정한 매월', 'monthly', '2026-10-13', ['RRULE:FREQ=MONTHLY;BYDAY=2TU'], '2026-12-08', '2026-12-10'],
    ['요일을 여러 개 정한 매주', 'weekly', '2026-12-07', ['RRULE:FREQ=WEEKLY;BYDAY=MO,WE'], '2026-12-09', '2026-12-10'],
    ['따로 옮긴 회차', 'monthly', '2026-10-25', ['RRULE:FREQ=MONTHLY'], '2026-12-27', '2026-12-28'],
    ['끝나는 날이 있음', 'daily', '2026-12-01', ['RRULE:FREQ=DAILY;UNTIL=20261231'], '2026-12-25', '2026-12-26'],
  ] as const)('안전하게 옮길 수 없으면(%s) 저장하지 않는다', async (_n, repeat, first, rec, from, to) => {
    await expect(move(repeat, first, [...rec], from, to)).rejects.toThrow('저장하지 않았어요');
    expect(patches()).toEqual([]);
  });
});

describe('이 기기 일정', () => {
  const put = (r: object) => (storage['pa.local.items.v1'] = JSON.stringify([r]));
  const saved = () => JSON.parse(storage['pa.local.items.v1']);

  it('반복 전체: 원본의 완료를 유지하고 매월은 고른 날로 옮긴다', async () => {
    put({ ...base, id: 'm', repeat: 'monthly', start: '2026-10-25', end: '2026-10-26', exdates: ['2026-11-25'] });
    const store = new LocalStore();
    const o = (await store.list(new Date(2026, 11, 1), new Date(2026, 11, 31)))[0];
    await store.update({ ...o, done: true }, { ...o, done: true, title: '물약', start: '2027-01-04', end: '2027-01-05' }, 'series');
    expect(saved()).toEqual([{ ...base, id: 'm', repeat: 'monthly', title: '물약', start: '2026-11-04', end: '2026-11-05', exdates: ['2026-12-04'] }]);
  });

  it('바꾼 것만 저장하고, 지운 일정은 저장했다고 하지 않는다', async () => {
    put({ ...base, title: '다른 창에서 고침' });
    await new LocalStore().update(base, { ...base, done: true }, 'this');
    expect(saved()[0]).toMatchObject({ title: '다른 창에서 고침', done: true });
    storage['pa.local.items.v1'] = '[]';
    await expect(new LocalStore().update(base, { ...base, done: true }, 'this')).rejects.toThrow('이미 지운');
  });
});

describe('구글 응답 문제', () => {
  it.each([429, 500, 503])('%s은 쉬운 한국어로 알린다', async (status) => {
    respond = () => json({ error: { message: 'Backend Error' } }, status);
    const e = await gapi('https://www.googleapis.com/calendar/v3/x').catch((x) => x);
    expect(e.message).toContain('1~2분 뒤 다시 시도해 주세요');
    expect(e.message).not.toMatch(/[A-Za-z]{3}/);
  });

  it('30초 동안 답이 없으면 멈추고, 저장됐는지 모른다고 알린다', async () => {
    vi.useFakeTimers();
    respond = (_r, init) => new Promise((_ok, no) => init.signal?.addEventListener('abort', () => no(new DOMException('', 'AbortError'))));
    const p = gapi('https://www.googleapis.com/calendar/v3/x', { method: 'POST', body: {} }).catch((x) => x);
    const slow = new Promise((r) => setTimeout(() => r('멈추지 않음'), 31_000));
    await vi.advanceTimersByTimeAsync(31_000);
    expect(await Promise.race([p, slow])).toMatchObject({ name: 'NetworkError', unsure: true });
  });
});

describe('가계부', () => {
  const HEAD = { 분류규칙: [], 설정: [] };

  it('4천원을 4000원으로 읽고, 못 읽거나 음수면 빠진 항목으로 알린다', () => {
    const row = (id: string, item: string, amount: string | number) => [id, '2026-12-30', '지출', item, amount, '식비', ''];
    const d = parseTables({
      ...HEAD, 고정지출: [['f', '월세', '오십만', '주거·공과금', 1, '2026-11'], ['g', '구독', '1만', '통신·구독', 1, '2026-11']],
      내역: [row('a', '김밥', '4천원'), row('b', '환불', -4500), row('c', '빵', '사천원'), row('d', '떡', '3만5천'), row('e', '차', '-300')],
    });
    expect(d.entries.map((e) => e.amount)).toEqual([4000, 35000]);
    expect(d.skipped).toEqual(['환불', '빵', '차', '고정 지출 월세']);
    expect(d.fixed.map((f) => f.amount)).toEqual([0, 10000]);
    expect(ledger.dueFixed(d, '2026-12-30').entries.map((e) => e.item)).toEqual(['구독']);
  });

  it('구분과 분류가 어긋나면 구분을 따른다', () => {
    const d = parseTables({ ...HEAD, 고정지출: [], 내역: [
      ['a', '2026-12-30', '수입', '중고 책', 5000, '교육', ''], ['b', '2026-12-30', '지출', '환불 수수료', 500, '기타수입', ''],
      ['c', '2026-12-30', '수입', '알 수 없음', 5000, '', ''],
    ] });
    expect(d.entries.map(ledger.isIncomeEntry)).toEqual([true, false, true]);
    expect(d.entries.map((e) => e.category)).toEqual(['교육', '기타수입', '기타수입']);
  });

  const useSheet = (rows: Record<string, (string | number)[][]>) => {
    respond = (r) => {
      if (r.url.includes('/drive/')) return json({ files: [{ id: 'S1', name: '가계부' }] });
      if (r.url.includes(':batchGet')) return json({ valueRanges: ['내역', '고정지출', '분류규칙', '설정'].map((t) => ({ values: [[], ...(rows[t] ?? [])] })) });
      const t = Object.keys(rows).find((x) => r.url.includes(`/values/'${x}'`));
      return json(t ? { values: rows[t].map((x) => [x[0]]) } : { sheets: [{ properties: { sheetId: 0, title: '내역' } }] });
    };
    return new LedgerStore(new GoogleSheetTables());
  };
  const written = () => sent.filter((r) => r.method === 'POST').flatMap((r) => (r.body.data ?? [r.body]).map((d: any) => [d.range, d.values]));

  it('내역 수정: 저장 직전에 행을 다시 찾아 바꾼 칸만 적고, 지워진 행은 되살리지 않는다', async () => {
    const e = { id: 'e1', date: '2026-12-30', item: '김밥', amount: 4000, category: '식비', memo: '' };
    const store = useSheet({ 내역: [['new'], ['e1']] });
    await store.editEntry(e, { ...e, memo: '점심' });
    expect(written()).toEqual([["'내역'!G3", [['점심']]]]);
    sent = [];
    await useSheet({ 내역: [['new']] }).editEntry(e, { ...e, memo: '점심' }).then(
      () => expect.unreachable(),
      (x) => expect(failText(x)).toContain('다른 곳에서 이미 지운 내역'),
    );
    expect(written()).toEqual([]);
  });

  it('같은 id의 행이 둘이면 둘 다 고친다', async () => {
    const e = { id: 'e1', date: '2026-12-30', item: '김밥', amount: 4000, category: '식비', memo: '' };
    await useSheet({ 내역: [['e1'], ['new'], ['e1']] }).editEntry(e, { ...e, memo: '점심' });
    expect(written()).toEqual([["'내역'!G2", [['점심']]], ["'내역'!G4", [['점심']]]]);
  });

  it('고정 지출 자동 등록은 시트에 직접 적은 금액을 바꾸지 않는다', async () => {
    await useSheet({ 고정지출: [['f', '구독', '1만', '통신·구독', 1, '2026-11']] }).load('2026-12-30');
    expect(written().filter(([range]) => range)).toEqual([["'고정지출'!F2", [['2026-12']]]]);
  });

  it('고정 지출 금액을 고쳐도 이번 달에 또 등록되지 않는다', async () => {
    const store = new LedgerStore(new LocalTables());
    const f = { id: 'r', item: '월세', amount: 500000, category: '주거·공과금', day: 5, lastMonth: '2026-11' };
    await store.saveFixed(f);
    const d: LedgerData = await store.load('2026-12-30');
    expect(ledger.hasFixedEntry(d, ' 월세', '2026-12')).toBe(true);
    expect(ledger.hasFixedEntry(d, '관리비', '2026-12')).toBe(false);
    await store.editFixed(f, { ...f, amount: 550000 }); // 등록 전에 열어 둔 화면에서 고침
    const after = await store.load('2026-12-30');
    expect(after.entries.map((e) => e.amount)).toEqual([500000]);
    expect(after.fixed).toEqual([{ ...f, amount: 550000, lastMonth: '2026-12' }]);
  });
});
