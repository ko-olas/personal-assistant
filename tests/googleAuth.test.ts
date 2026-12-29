import { beforeEach, describe, expect, it, vi } from 'vitest';

const cap = vi.hoisted(() => ({ native: true, authorize: vi.fn(), clearToken: vi.fn() }));
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => cap.native },
  registerPlugin: () => ({ authorize: cap.authorize, clearToken: cap.clearToken }),
}));
vi.mock('@capacitor/app', () => ({ App: {} }));

const CAL = 'https://www.googleapis.com/auth/calendar';
const DRIVE = 'https://www.googleapis.com/auth/drive.file';
const ok = (accessToken: string, grantedScopes = [CAL, DRIVE]) => ({ status: 'ok', accessToken, grantedScopes });
const fail = (code: string, message = '플러그인 메시지 (구글 코드 8)') => Object.assign(new Error(message), { code });
const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status });

const EVENTS = 'https://www.googleapis.com/calendar/v3/calendars/c/events';
let storage: Record<string, string>;
let sent: { method: string; url: string; token: string; body: any }[];
let respond: (r: (typeof sent)[number]) => Response | Promise<Response>;

/** 토큰은 모듈 안 메모리에 있으므로 시험마다 앱을 새로 켠 것처럼 다시 불러옵니다 */
async function start() {
  vi.resetModules();
  const [auth, api, errors, tables, move, stores] = await Promise.all([
    import('../src/google/auth'), import('../src/google/api'), import('../src/google/errors'),
    import('../src/ledger/tables'), import('../src/lib/moveLocal'), import('../src/store'),
  ]);
  return { ...auth, ...api, ...errors, ...tables, ...move, ...stores };
}

beforeEach(() => {
  vi.useRealTimers();
  cap.native = true;
  cap.authorize.mockReset().mockResolvedValue(ok('t1'));
  cap.clearToken.mockReset().mockResolvedValue(undefined);
  storage = {};
  sent = [];
  respond = () => json({});
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => storage[k] ?? null,
    setItem: (k: string, v: string) => (storage[k] = v),
    removeItem: (k: string) => delete storage[k],
  });
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal('window', {});
  vi.stubGlobal('fetch', async (url: URL, init: any) => {
    const r = {
      method: init.method, url: decodeURIComponent(String(url)), token: init.headers.Authorization.slice(7),
      body: init.body && JSON.parse(init.body),
    };
    sent.push(r);
    return respond(r);
  });
});

describe('앱: 토큰', () => {
  it('화면 없이 받고, 동시 요청은 한 번만 받아 나눠 쓰며, 저장하지 않는다', async () => {
    const a = await start();
    await Promise.all([a.gapi(EVENTS), a.gapi(EVENTS), a.gapi(EVENTS)]);
    expect(cap.authorize.mock.calls).toEqual([[{ scopes: [CAL, DRIVE], interactive: false }]]);
    expect(sent.map((r) => r.token)).toEqual(['t1', 't1', 't1']);
    expect(storage).toEqual({});
  });

  it('몇 분만 재사용하고 다시 받는다', async () => {
    const a = await start();
    vi.useFakeTimers();
    await a.getToken();
    vi.advanceTimersByTime(4 * 60_000);
    await a.getToken();
    expect(cap.authorize).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(2 * 60_000);
    cap.authorize.mockResolvedValue(ok('t2'));
    expect(await a.getToken()).toBe('t2');
  });

  it('401이면 토큰을 지우고 새로 받아 같은 요청을 한 번만 다시 보낸다', async () => {
    const a = await start();
    cap.authorize.mockResolvedValueOnce(ok('t1')).mockResolvedValue(ok('t2'));
    respond = (r) => (r.token === 't1' ? json({}, 401) : json({ done: 1 }));
    expect(await a.gapi(EVENTS, { method: 'POST', body: { a: 1 } })).toEqual({ done: 1 });
    expect(cap.clearToken.mock.calls).toEqual([[{ token: 't1' }]]);
    expect(sent.map((r) => [r.method, r.token, r.body.a])).toEqual([['POST', 't1', 1], ['POST', 't2', 1]]);
  });

  it('다시 받아도 401이면 멈추고 다시 연결을 안내한다', async () => {
    const a = await start();
    cap.authorize.mockResolvedValueOnce(ok('t1')).mockResolvedValue(ok('t2'));
    respond = () => json({}, 401);
    await expect(a.gapi(EVENTS)).rejects.toBeInstanceOf(a.AuthError);
    expect(sent).toHaveLength(2);
  });

  it('기기 보관함에서 거절된 토큰이 또 나오면 지우고 다시 받는다', async () => {
    const a = await start();
    await a.getToken();
    await a.rejectToken('t1');
    cap.authorize.mockResolvedValueOnce(ok('t1')).mockResolvedValue(ok('t2'));
    expect(await a.getToken()).toBe('t2');
    expect(cap.clearToken).toHaveBeenCalledTimes(2);
  });

  it('오류를 code로 구분하고, 만료로 오해하지 않는다', async () => {
    const a = await start();
    cap.authorize.mockRejectedValue(fail('NETWORK'));
    await expect(a.gapi(EVENTS)).rejects.toBeInstanceOf(a.NetworkError);
    cap.authorize.mockRejectedValue(fail('UNKNOWN'));
    const e = await a.gapi(EVENTS).catch((x) => x);
    expect(e).toBeInstanceOf(a.ConnectError);
    expect(e.message).toBe('플러그인 메시지 (구글 코드 8)');
    cap.authorize.mockRejectedValue(fail('CONFIG', ''));
    await expect(a.gapi(EVENTS)).rejects.toThrow('구글 설정의 패키지 이름과 SHA-1을 확인');
    cap.authorize.mockRejectedValue(fail('CANCELED'));
    await expect(a.signIn('')).rejects.toBeInstanceOf(a.CanceledError);
    expect(sent).toEqual([]);
  });

  it('허용이 필요하면 다시 연결을 안내한다', async () => {
    const a = await start();
    expect(a.needsSignIn()).toBe(false); // 켜자마자 배너를 띄우지 않음
    cap.authorize.mockResolvedValue({ status: 'needsConsent' });
    await expect(a.getToken()).rejects.toBeInstanceOf(a.AuthError);
  });

  it('드라이브만 거부하면 일정은 되고 가계부만 권한 안내', async () => {
    const a = await start();
    cap.authorize.mockImplementation(async (o: any) =>
      o.interactive || o.scopes.length === 1 ? ok('cal', [CAL]) : { status: 'needsConsent' });
    await a.gapi(EVENTS); // 앱을 다시 켠 경우
    expect(sent).toHaveLength(1);
    await expect(new a.GoogleSheetTables().readAll()).rejects.toBeInstanceOf(a.LedgerScopeError);
    expect(sent).toHaveLength(1);

    await a.signIn(''); // 허용 화면에서 거부한 직후
    expect(a.hasLedgerScope()).toBe(false);
  });

  it('캘린더 권한을 거부하면 연결하지 않는다', async () => {
    const a = await start();
    cap.authorize.mockResolvedValue(ok('d', [DRIVE]));
    await expect(a.signIn('')).rejects.toThrow('캘린더 권한');
  });

  it('연결 해제는 토큰만 지우고, 늦게 온 토큰을 되살리지 않는다', async () => {
    const a = await start();
    await a.signIn('');
    await a.signOut();
    expect(cap.clearToken.mock.calls).toEqual([[{ token: 't1' }]]);
    expect(sent).toEqual([]); // 구글 권한 취소 요청 없음

    let answer!: (x: unknown) => void;
    cap.authorize.mockReturnValue(new Promise((r) => (answer = r)));
    const late = a.getToken();
    await a.signOut();
    answer(ok('late'));
    await late;
    expect(a.hasLedgerScope()).toBe(false);
  });
});

describe('앱: 다른 계정 고르기', () => {
  it('첫 연결에는 selectAccount를 보내지 않고, 계정을 바꿀 때만 보낸다', async () => {
    const a = await start();
    await a.signIn('');
    await a.signIn('', true);
    expect(cap.authorize.mock.calls.map(([o]) => o)).toEqual([
      { scopes: [CAL, DRIVE], interactive: true },
      { scopes: [CAL, DRIVE], interactive: true, selectAccount: true },
    ]);
  });

  it('취소하면 이전 계정 토큰을 그대로 쓴다', async () => {
    const a = await start();
    await a.signIn('');
    cap.authorize.mockRejectedValueOnce(fail('CANCELED'));
    await expect(a.signIn('', true)).rejects.toBeInstanceOf(a.CanceledError);
    expect(await a.getToken()).toBe('t1');
    expect(a.hasLedgerScope()).toBe(true);
    expect(cap.authorize).toHaveBeenCalledTimes(2);
  });

  it.each(['전', '중'])('선택 화면이 뜨기 %s에 시작한 조용한 요청이 늦게 와도 이전 계정으로 돌아가지 않는다', async (when) => {
    const a = await start();
    let late!: (x: unknown) => void;
    let pick!: (x: unknown) => void;
    cap.authorize.mockImplementation((o: any) => new Promise((r) => (o.interactive ? (pick = r) : (late = r))));
    let old = when === '전' ? a.getToken() : null;
    const picking = a.signIn('', true);
    old ??= a.getToken();
    pick(ok('new'));
    await picking;
    late(ok('old'));
    await old;
    expect(await a.getToken()).toBe('new');
  });
});

describe('캘린더 찾기', () => {
  it('못 찾으면 null이고 아무것도 만들지 않는다', async () => {
    const a = await start();
    respond = (r) => (r.url.includes('/calendarList/old') ? json({ error: {} }, 404) : json({ items: [{ id: 'x', summary: '다른 것' }] }));
    expect(await a.findCalendar('개인 비서', 'old')).toBeNull();
    expect(sent.every((r) => r.method === 'GET')).toBe(true);
  });

  it.each([true, false])('저장된 캘린더 확인이 실패하면 없음으로 보지 않는다 (앱: %s)', async (native) => {
    cap.native = native;
    storage['pa.google.token.v1'] = JSON.stringify({ access_token: 'w', expires_at: Date.now() + 3600_000 });
    const a = await start();
    respond = () => { throw new TypeError('Failed to fetch'); };
    await expect(a.findCalendar('개인 비서', 'old')).rejects.toBeInstanceOf(a.NetworkError);
    respond = () => json({ error: { message: 'x' } }, 503);
    await expect(a.findCalendar('개인 비서', 'old')).rejects.toBeInstanceOf(a.ApiError);
    expect(sent).toHaveLength(2);
  });
});

describe('가계부 시트', () => {
  it('앱에서는 못 찾으면 만들지 않고, 확인한 뒤에만 만든다', async () => {
    const a = await start();
    respond = (r) => json(r.method === 'POST' ? { spreadsheetId: 'S' } : { files: [] });
    const t = new a.GoogleSheetTables();
    await expect(t.readAll()).rejects.toBeInstanceOf(a.LedgerMissingError);
    expect(sent).toEqual([]); // 사용자가 누르기 전에는 찾지도 않음
    await expect(t.search()).rejects.toBeInstanceOf(a.LedgerMissingError);
    expect(sent.every((r) => r.method === 'GET')).toBe(true);
    await t.create();
    expect(sent.filter((r) => r.method === 'POST')).toHaveLength(1);
    expect(await t.url()).toContain('/S/');
  });

  it('찾는 중 통신이 끊기면 못 찾은 것으로 보지 않는다', async () => {
    const a = await start();
    respond = () => { throw new TypeError(); };
    await expect(new a.GoogleSheetTables().create()).rejects.toBeInstanceOf(a.NetworkError);
    expect(sent).toHaveLength(1);
  });
});

describe('앱: 정해 둔 캘린더와 가계부만 쓰기', () => {
  const FILE = 'pa.ledger.file.v1';
  const row = [['e1', '2026-12-30', '지출', '커피', 1, '식비', '']];

  it('연결할 때 찾은 가계부 id를 저장하고, 다시 켜도 찾지 않고 그 파일만 연다', async () => {
    let a = await start();
    respond = () => json({ files: [{ id: 'S1', name: '가계부' }] });
    await new a.GoogleSheetTables().connect();
    expect(storage[FILE]).toBe('S1');
    a = await start();
    sent = [];
    respond = (r) => json(r.url.includes('/drive/') ? { name: '가계부' } : { valueRanges: [{}, {}, {}, {}] });
    await new a.GoogleSheetTables().readAll();
    await new a.GoogleSheetTables().connect();
    expect(sent.map((r) => new URL(r.url).pathname)).toEqual(['/drive/v3/files/S1', '/v4/spreadsheets/S1/values:batchGet']);
  });

  it.each([
    ['다른 계정(404)', () => json({ error: {} }, 404), 'AccountError'],
    ['권한 없음(403)', () => json({ error: { status: 'PERMISSION_DENIED' } }, 403), 'AccountError'],
    ['사용량 초과(403)', () => json({ error: { errors: [{ reason: 'userRateLimitExceeded' }] } }, 403), 'BusyError'],
    ['휴지통', () => json({ name: '가계부', trashed: true }), 'LedgerGoneError'],
    ['합쳐짐', () => json({ name: '(합쳐짐) 가계부' }), 'LedgerGoneError'],
    ['통신 끊김', () => { throw new TypeError(); }, 'NetworkError'],
  ])('가계부 %s: 읽기·저장·삭제를 멈추고 다른 파일을 찾거나 만들지 않는다', async (_n, answer, name) => {
    const a = await start();
    storage[FILE] = 'S1';
    respond = answer;
    const t = new a.GoogleSheetTables();
    for (const go of [() => t.readAll(), () => t.upsert('내역', row), () => t.remove('내역', 'e1')]) {
      await expect(go()).rejects.toMatchObject({ name });
    }
    expect(sent.map((r) => `${r.method} ${new URL(r.url).pathname}`)).toEqual(Array(3).fill('GET /drive/v3/files/S1'));
    expect(storage[FILE]).toBe('S1');
  });

  it('캘린더가 지금 계정에 없으면 멈추고, 항목 하나만 없으면 계정 문제로 보지 않는다', async () => {
    const a = await start();
    const input = { ...item, reminders: [10] };
    respond = (r) => (r.url.includes('/calendarList/') ? json({ accessRole: 'owner' }) : json({ error: { message: '없음' } }, 404));
    const store = new a.GoogleStore('c');
    await expect(store.remove({ ...input, id: 'x' }, 'this')).rejects.toBeInstanceOf(a.ApiError);

    respond = () => json({ error: {} }, 404);
    await expect(store.create(input)).rejects.toBeInstanceOf(a.AccountError);
    sent = [];
    await expect(store.create(input)).rejects.toBeInstanceOf(a.AccountError);
    await expect(store.list(new Date(), new Date())).rejects.toBeInstanceOf(a.AccountError);
    expect(sent).toEqual([]);
  });
});

const item = { type: 'event', title: '치과', allDay: false, start: '2026-12-30T15:00:00', end: '2026-12-30T16:00:00', reminders: [10], done: false, repeat: 'none' } as const;

describe('저장 실패', () => {
  it('자동으로 다시 보내지 않고, 사용자가 다시 저장하면 같은 id를 쓴다', async () => {
    const a = await start();
    const store = new a.GoogleStore('c');
    respond = () => { throw new TypeError(); };
    const e = await store.create({ ...item, reminders: [10] }).catch((x) => x);
    expect(sent).toHaveLength(1);
    expect(a.failText(e)).toContain('저장되지 않았어요');

    respond = (r) => (r.method === 'POST' ? json({ error: {} }, 409) : json({})); // 사실은 저장되어 있었음
    await store.create({ ...item, reminders: [10] });
    expect(sent[1].body.id).toBe(sent[0].body.id);
    expect(sent[0].body.id).toMatch(/^[0-9a-v]{5,}$/);
    expect(sent[2]).toMatchObject({ method: 'PATCH', url: `${EVENTS}/${sent[0].body.id}` });

    respond = () => json({});
    await store.create({ ...item, reminders: [10] }); // 성공한 뒤에는 새 일정
    expect(sent[3].body.id).not.toBe(sent[0].body.id);
  });

  it('반복 전체 수정을 다시 저장해도 두 번 옮겨지지 않는다', async () => {
    const a = await start();
    const store = new a.GoogleStore('c');
    let masterStart = '2026-12-01T15:00:00+09:00';
    let lose = true;
    respond = (r) => {
      if (r.method === 'GET') return json({ start: { dateTime: masterStart }, recurrence: ['RRULE:FREQ=DAILY'] });
      masterStart = `${r.body.start.dateTime}+09:00`;
      if (!lose) return json({});
      lose = false;
      throw new TypeError(); // 저장됐지만 응답을 못 받음
    };
    const occ = { ...item, reminders: [10], repeat: 'daily' as const, id: 'm_1', seriesId: 'm' };
    const next = { ...item, reminders: [10], repeat: 'daily' as const, start: '2026-12-30T16:00:00', end: '2026-12-30T17:00:00' };
    await expect(store.update(occ, next, 'series')).rejects.toBeInstanceOf(a.NetworkError);
    const first = masterStart;
    await store.update(occ, next, 'series');
    expect(masterStart).toBe(first);
  });
});

describe('반복 규칙', () => {
  const ev = { id: 'm_1', recurringEventId: 'm', summary: '운동', start: { dateTime: '2026-12-30T15:00:00+09:00' }, end: { dateTime: '2026-12-30T16:00:00+09:00' } };
  const RULE = ['RRULE:FREQ=WEEKLY;BYDAY=MO,WE'];

  it('원본을 한 번 못 읽어도 반복이 사라지지 않고, 다음에 다시 읽는다', async () => {
    const a = await start();
    const store = new a.GoogleStore('c');
    let broken = true;
    respond = (r) => {
      if (r.method === 'PATCH' || r.url.includes('calendarList')) return json({});
      if (r.url.endsWith('/events/m')) return broken ? json({ error: { message: 'x' } }, 500) : json({ start: ev.start, recurrence: RULE });
      return json({ items: [ev] });
    };
    const [shown] = await store.list(new Date(), new Date());
    broken = false;
    const { id: _i, seriesId: _s, ...input } = shown;
    await store.update(shown, { ...input, title: '제목만' }, 'series');
    const patch = sent.find((r) => r.method === 'PATCH')!;
    expect(patch.body.summary).toBe('제목만');
    expect(patch.body).not.toHaveProperty('recurrence');
    expect((await store.list(new Date(), new Date()))[0].repeat).toBe('weekly');
  });

  it('다시 읽기 전에 만든 저장소도 실패를 기억하지 않는다', async () => {
    const a = await start();
    const store = new a.GoogleStore('c');
    let broken = true;
    respond = (r) => (r.url.endsWith('/events/m') ? (broken ? json({ error: {} }, 500) : json({ recurrence: RULE })) : json({ items: [ev] }));
    expect((await store.list(new Date(), new Date()))[0].repeat).toBe('none');
    broken = false;
    expect((await store.list(new Date(), new Date()))[0].repeat).toBe('weekly');
  });

  it('사용자가 바꾼 경우에만 반복을 보낸다', async () => {
    const a = await start();
    const store = new a.GoogleStore('c');
    respond = (r) => json(r.method === 'GET' ? { start: { dateTime: '2026-12-30T15:00:00' }, recurrence: RULE } : {});
    const occ = { ...item, reminders: [10], id: 'm_1', seriesId: 'm', repeat: 'weekly' as const };
    const patched = () => sent.filter((r) => r.method === 'PATCH').at(-1)!.body;
    await store.update(occ, { ...occ, repeat: 'daily' }, 'series');
    expect(patched().recurrence).toEqual(['RRULE:FREQ=DAILY']);
    await store.update(occ, { ...occ, repeat: 'none' }, 'series');
    expect(patched().recurrence).toEqual([]);
    await store.update({ ...item, reminders: [10], id: 'x' }, { ...item, reminders: [10], title: '새 제목' }, 'this');
    expect(patched()).not.toHaveProperty('recurrence');
    await store.update({ ...item, reminders: [10], id: 'x' }, { ...item, reminders: [10], repeat: 'daily' }, 'this');
    expect(patched().recurrence).toEqual(['RRULE:FREQ=DAILY']);
  });

  it('반복 전체의 시각을 옮기면 빼 둔 회차도 함께 옮긴다', async () => {
    const a = await start();
    const { TIME_ZONE } = await import('../src/lib/date');
    respond = (r) => json(r.method === 'GET'
      ? { start: { dateTime: '2026-12-30T15:00:00' }, recurrence: ['RRULE:FREQ=DAILY;COUNT=9', `EXDATE;TZID=${TIME_ZONE}:20261231T150000`] } : {});
    const occ = { ...item, reminders: [10], id: 'm_1', seriesId: 'm', repeat: 'daily' as const };
    await new a.GoogleStore('c').update(occ, { ...occ, start: '2026-12-30T16:30:00', end: '2026-12-30T17:30:00' }, 'series');
    expect(sent.at(-1)!.body.recurrence).toEqual(['RRULE:FREQ=DAILY;COUNT=9', `EXDATE;TZID=${TIME_ZONE}:20261231T163000`]);
  });
});

describe('구글 연결이 풀릴 때', () => {
  it('쓰던 중 취소하면 연결을 유지하고, 로컬 모드가 되면 계속 알린다', async () => {
    const { afterCancel, localOnlyWarning, rememberLinked } = await import('../src/lib/linkState');
    expect(afterCancel('google', false)).toBe('blocked');
    expect(afterCancel('google', true)).toBe('local');
    expect(afterCancel('local', false)).toBe('local');
    expect(localOnlyWarning(true, 'local')).toBe(false); // 처음부터 로컬로만 쓴 사람
    rememberLinked();
    expect(localOnlyWarning(true, 'local')).toBe(true);
    expect(localOnlyWarning(true, 'google')).toBe(false);
    expect(localOnlyWarning(false, 'local')).toBe(false); // 웹은 그대로
  });

  it('폰 너비에서 알림이 아래 버튼을 막지 않는다', async () => {
    const css = (await import('node:fs')).readFileSync('src/styles.css', 'utf8');
    expect(css.slice(css.indexOf('@media (max-width: 760px)'))).toMatch(/\.toasts \{[^}]*pointer-events: none/);
  });
});

describe('작업 도중 가계부 파일이 바뀔 때', () => {
  it.each(['upsert', 'remove', 'readAll'] as const)('%s: 새 파일에 적지 않고 멈춘다', async (op) => {
    const a = await start();
    storage['pa.ledger.file.v1'] = 'S1';
    respond = (r) => {
      if (r.url.includes('/drive/')) return json({ name: '가계부' });
      storage['pa.ledger.file.v1'] = 'S2'; // 첫 시트 요청 도중 계정을 바꿈
      if (r.url.includes(':batchGet')) return json({ valueRanges: [{ values: [[], ['', '2026-12-30', '', '커피', 1]] }, {}, {}, {}] });
      return json({ values: [['x'], ['e1']], sheets: [{ properties: { sheetId: 1, title: '내역' } }] });
    };
    const t = new a.GoogleSheetTables();
    const run = { upsert: () => t.upsert('내역', [['e1', 1]]), remove: () => t.remove('내역', 'e1'), readAll: () => t.readAll() }[op];
    await expect(run()).rejects.toBeInstanceOf(a.AccountError);
    expect(sent.filter((r) => r.url.includes('S2') || r.method === 'POST')).toEqual([]);
    await expect(t.upsert('내역', [['e9', 1]])).rejects.toBeInstanceOf(a.AccountError); // 이전 화면에 남은 저장도 멈춤
    expect(sent.filter((r) => r.url.includes('S2') || r.method === 'POST')).toEqual([]);
  });
});

describe('폰에만 있던 내용 옮기기', () => {
  const ITEMS = 'pa.local.items.v1';
  const LEDGER = 'pa.ledger.local.v1';

  it('거절하면 지우지 않고, 새로 적기 전에는 다시 묻지 않는다', async () => {
    const a = await start();
    storage[ITEMS] = JSON.stringify([{ ...item, id: 'a' }]);
    storage[LEDGER] = JSON.stringify({ 내역: [['e1', '2026-12-29', '지출', '커피', 4500, '식비', '']] });
    for (const p of ['items', 'ledger'] as const) {
      expect(await a.shouldAsk(p)).toBe(true);
      await a.rememberDeclined(p);
      expect(await a.shouldAsk(p)).toBe(false);
    }
    expect(await a.countLocal()).toEqual({ items: 1, ledger: 1, hasLedger: true });
    storage[ITEMS] = JSON.stringify([{ ...item, id: 'a' }, { ...item, id: 'b' }]);
    expect(await a.shouldAsk('items')).toBe(true);
    expect(await a.shouldAsk('ledger')).toBe(false);
    expect(sent).toEqual([]);
  });

  it('옮기다 끊기면 못 옮긴 것만 남고, 다시 옮길 때 이미 옮긴 것은 건드리지 않는다', async () => {
    const a = await start();
    storage[ITEMS] = JSON.stringify([{ ...item, id: 'a' }, { ...item, id: 'b' }]);
    respond = () => { if (sent.length === 2) throw new TypeError(); return json({}); };
    await expect(a.moveItems('c')).rejects.toBeInstanceOf(a.NetworkError);
    expect(JSON.parse(storage[ITEMS]).map((r: any) => r.id)).toEqual(['b']);
    respond = () => json({ error: {} }, 409); // 응답만 못 받았고 실제로는 저장됨. 그 뒤 구글에서 고치거나 지웠을 수 있음
    expect(await a.moveItems('c')).toBe(1);
    expect(sent).toHaveLength(3); // PATCH로 덮지 않음
    expect(sent[2]).toMatchObject({ method: 'POST', body: { id: sent[1].body.id } });
    expect(JSON.parse(storage[ITEMS])).toEqual([]);
  });

  it('가계부를 옮기다 끊기면 못 옮긴 표만 폰에 남고, 다 옮기면 비운다', async () => {
    const a = await start();
    storage['pa.ledger.file.v1'] = 'S1';
    storage[LEDGER] = JSON.stringify({ 내역: [['e1', '2026-12-30', '지출', '커피', 1, '식비', '']], 설정: [['월예산', 100]] });
    let writes = 0;
    respond = (r) => {
      if (r.url.includes('/drive/')) return json({ name: '가계부' });
      if (r.url.includes(':batchGet')) return json({ valueRanges: [{}, {}, {}, {}] });
      if (r.method === 'POST' && ++writes === 2) throw new TypeError();
      return json({ values: [], sheets: ['내역', '고정지출', '분류규칙', '설정'].map((title, sheetId) => ({ properties: { sheetId, title } })) });
    };
    await expect(a.moveLedger(new a.GoogleSheetTables(), true)).rejects.toBeInstanceOf(a.NetworkError);
    expect(await a.countLocal()).toMatchObject({ ledger: 0, hasLedger: true });
    await a.moveLedger(new a.GoogleSheetTables(), true);
    expect(storage[LEDGER]).toBeUndefined();
  });

  it('지우거나 따로 고친 회차를 EXDATE로 함께 옮긴다', async () => {
    const a = await start();
    const { TIME_ZONE } = await import('../src/lib/date');
    storage[ITEMS] = JSON.stringify([
      // 09:00짜리는 시작 시각과 맞지 않아 실제로 빠진 회차가 아님
      { ...item, id: 'a', repeat: 'daily', exdates: ['2026-12-31T15:00:00', '2027-01-02T15:00:00', '2027-01-03T09:00:00'] },
      { ...item, id: 'b', allDay: true, start: '2026-12-30', end: '2026-12-31', repeat: 'weekly', exdates: ['2027-01-06'] },
      { ...item, id: 'c', repeat: 'daily' },
    ]);
    await a.moveItems('c');
    expect(sent.map((r) => r.body.recurrence)).toEqual([
      ['RRULE:FREQ=DAILY', `EXDATE;TZID=${TIME_ZONE}:20261231T150000,20270102T150000`],
      ['RRULE:FREQ=WEEKLY', 'EXDATE;VALUE=DATE:20270106'],
      ['RRULE:FREQ=DAILY'],
    ]);
  });

  it('가계부가 없으면 만들지 않고 폰의 내역을 남긴다', async () => {
    const a = await start();
    storage[LEDGER] = JSON.stringify({ 내역: [['e1']] });
    respond = () => json({ files: [] });
    await expect(a.moveLedger(new a.GoogleSheetTables(), true)).rejects.toBeInstanceOf(a.LedgerMissingError);
    expect(storage[LEDGER]).toContain('e1');
    expect(sent.every((r) => r.method === 'GET')).toBe(true);
  });
});

describe('웹 (기존 동작)', () => {
  beforeEach(() => {
    cap.native = false;
  });
  const save = (expires_at: number) =>
    (storage['pa.google.token.v1'] = JSON.stringify({ access_token: 'w', expires_at, scope: `${CAL} ${DRIVE}` }));

  it('저장된 토큰을 쓰고, 401이면 다시 보내지 않고 지운다', async () => {
    save(Date.now() + 3600_000);
    const a = await start();
    expect(a.needsSignIn()).toBe(false);
    expect(a.hasLedgerScope()).toBe(true);
    respond = () => json({}, 401);
    await expect(a.gapi(EVENTS)).rejects.toBeInstanceOf(a.AuthError);
    expect(sent.map((r) => r.token)).toEqual(['w']);
    expect(storage['pa.google.token.v1']).toBeUndefined();
    expect(cap.authorize).not.toHaveBeenCalled();
  });

  it('만료되면 요청하지 않고, 켜자마자 다시 연결을 안내한다', async () => {
    save(Date.now() - 1);
    const a = await start();
    expect(a.needsSignIn()).toBe(true);
    await expect(a.gapi(EVENTS)).rejects.toBeInstanceOf(a.AuthError);
    expect(sent).toEqual([]);
  });

  it('클라이언트 ID가 있어야 하고, 로그인 창으로 받은 토큰을 저장하며, 해제하면 권한을 취소한다', async () => {
    const a = await start();
    await expect(a.signIn('')).rejects.toThrow('클라이언트 ID');
    const revoke = vi.fn();
    vi.stubGlobal('window', { google: { accounts: { oauth2: {
      initTokenClient: (o: any) => ({ requestAccessToken: () => o.callback({ access_token: 'new', expires_in: 3600, scope: CAL }) }),
      revoke,
    } } } });
    await a.signIn('test-client');
    expect(await a.getToken()).toBe('new');
    expect(a.hasLedgerScope()).toBe(false);
    await a.signOut();
    expect(revoke.mock.calls[0][0]).toBe('new');
    expect(storage).toEqual({});
  });

  it('가계부 시트가 없으면 바로 만든다', async () => {
    save(Date.now() + 3600_000);
    const a = await start();
    respond = (r) => json(r.method === 'POST' ? { spreadsheetId: 'S' } : { files: [] });
    expect(await new a.GoogleSheetTables().url()).toContain('/S/');
  });
});
