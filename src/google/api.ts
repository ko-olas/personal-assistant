import { getToken, hasLedgerScope, rejectToken } from './auth';
import { AccountError, ApiError, AuthError, BusyError, LedgerScopeError, NetworkError } from './errors';
import { isApp } from '../lib/platform';
import { TIME_ZONE } from '../lib/date';

const BASE = 'https://www.googleapis.com/calendar/v3';

/* eslint-disable @typescript-eslint/no-explicit-any */
export type GEvent = any;

interface Opts {
  method?: string;
  body?: unknown;
  /** 배열이면 같은 이름으로 여러 번 붙입니다 */
  query?: Record<string, string | string[] | undefined>;
}

/** 캘린더 API */
export function gfetch<T = any>(path: string, opts: Opts = {}): Promise<T> {
  return gapi(BASE + path, opts);
}

let pending = 0;
/** 아직 끝나지 않은 구글 요청 수 */
export const pendingRequests = () => pending;

/** 이 시간 안에 응답이 없으면 기다리지 않고 알립니다 */
const TIMEOUT = 30_000;

/** 구글 API 공통 호출 */
export async function gapi<T = any>(address: string, opts: Opts = {}): Promise<T> {
  pending++;
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TIMEOUT);
  try {
    return await request<T>(address, opts, abort.signal);
  } finally {
    clearTimeout(timer);
    pending--;
  }
}

const NO_ANSWER = '구글의 응답이 오지 않아요. 잠시 뒤 다시 시도해 주세요.';

/** 멈추라는 신호를 모르는 작업(앱의 로그인 부품)도 제한 시간이 지나면 그만 기다리기 */
function limited<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(new NetworkError(false, NO_ANSWER));
    if (signal.aborted) stop();
    signal.addEventListener('abort', stop);
    p.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

async function request<T = any>(address: string, opts: Opts, signal: AbortSignal): Promise<T> {
  const method = opts.method ?? 'GET';
  let token = await limited(getToken(), signal);
  // 앱에서 드라이브 권한만 거부한 경우: 일정은 그대로 쓰고 가계부만 안내
  if (isApp() && !address.startsWith(BASE) && !hasLedgerScope()) throw new LedgerScopeError();
  const url = new URL(address);
  for (const [k, v] of Object.entries(opts.query ?? {})) for (const x of [v ?? []].flat()) url.searchParams.append(k, x);
  // 응답을 못 받으면 자동으로 다시 보내지 않습니다 (두 번 저장될 수 있음)
  const lost = () => new NetworkError(method !== 'GET' && navigator.onLine !== false, signal.aborted ? NO_ANSWER : undefined);
  const send = async () => {
    try {
      return await fetch(url, {
        method,
        signal,
        cache: 'no-store', // 항상 최신 내용을 읽기
        headers: {
          Authorization: `Bearer ${token}`,
          ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      });
    } catch {
      throw lost();
    }
  };
  let res = await send();
  if (res.status === 401 && (await limited(rejectToken(token), signal))) {
    // 401은 구글이 처리하지 않은 요청이라 한 번 다시 보내도 안전합니다
    token = await limited(getToken(), signal);
    res = await send();
    if (res.status === 401) await rejectToken(token);
  }
  if (res.status === 401) throw new AuthError();
  if (res.status === 204 || res.status === 410) return undefined as T; // 삭제 성공 / 이미 삭제됨
  if (res.status === 429 || res.status >= 500) throw new BusyError(res.status);
  if (!res.ok) {
    let msg = `${res.status}`;
    let missing = res.status === 404;
    let limit = false;
    try {
      const err = (await res.json()).error;
      limit = res.status === 403 && /rateLimitExceeded|RATE_LIMIT_EXCEEDED|quotaExceeded"/i.test(JSON.stringify(err)) && !/storageQuota/i.test(JSON.stringify(err));
      msg = err?.message ?? msg;
      missing ||= res.status === 403 && !/limit|quota|exhausted|SERVICE_DISABLED|accessNotConfigured/i.test(JSON.stringify(err));
      if (JSON.stringify(err).includes('SERVICE_DISABLED')) {
        const name = url.hostname.startsWith('sheets') ? 'Google Sheets API' : url.pathname.startsWith('/drive') ? 'Google Drive API' : 'Google Calendar API';
        msg = `구글 콘솔에서 ${name}를 '사용'으로 켜 주세요. 방금 켰다면 몇 분 뒤 다시 시도하세요.`;
      }
    } catch {
      /* ignore */
    }
    if (limit) throw new BusyError(res.status);
    throw new ApiError(`구글 오류: ${msg}`, res.status, missing);
  }
  try {
    return await res.json();
  } catch {
    throw lost();
  }
}

/** 저장된 id가 유효하면 그대로, 아니면 같은 이름의 내 캘린더를 찾습니다. 없으면 null */
export async function findCalendar(name: string, savedId: string): Promise<string | null> {
  if (savedId) {
    try {
      await gfetch(`/users/me/calendarList/${encodeURIComponent(savedId)}`);
      return savedId;
    } catch (e) {
      // '없음'이 확실할 때만 다음으로. 통신 오류를 '없음'으로 오해하면 캘린더가 또 생깁니다
      if (!(e instanceof ApiError && e.status === 404)) throw e;
    }
  }
  let pageToken: string | undefined;
  do {
    const page = await gfetch('/users/me/calendarList', { query: { pageToken, minAccessRole: 'owner' } });
    const found = (page.items ?? []).find((c: any) => c.summary === name);
    if (found) return found.id;
    pageToken = page.nextPageToken;
  } while (pageToken);
  return null;
}

/** 앱: 연결할 때 정한 캘린더가 지금 계정의 것인지. 아니면 AccountError */
export async function checkCalendar(id: string): Promise<void> {
  try {
    const c = await gfetch(`/users/me/calendarList/${encodeURIComponent(id)}`);
    if (c && (c.accessRole ?? 'owner') === 'owner') return;
  } catch (e) {
    if (!(e instanceof ApiError && e.missing)) throw e;
  }
  throw new AccountError();
}

export async function createCalendar(name: string): Promise<string> {
  const created = await gfetch('/calendars', { method: 'POST', body: { summary: name, timeZone: TIME_ZONE } });
  return created.id;
}

export async function getDefaultReminders(calendarId: string): Promise<number[]> {
  const entry = await gfetch(`/users/me/calendarList/${encodeURIComponent(calendarId)}`);
  return (entry.defaultReminders ?? []).map((r: any) => r.minutes as number);
}
