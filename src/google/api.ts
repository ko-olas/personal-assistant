import { AuthError, clearToken, getToken } from './auth';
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

/** 구글 API 공통 호출 */
export async function gapi<T = any>(address: string, opts: Opts = {}): Promise<T> {
  pending++;
  try {
    return await request<T>(address, opts);
  } finally {
    pending--;
  }
}

async function request<T = any>(address: string, opts: Opts = {}): Promise<T> {
  const token = getToken();
  if (!token) throw new AuthError();
  const url = new URL(address);
  for (const [k, v] of Object.entries(opts.query ?? {})) for (const x of [v ?? []].flat()) url.searchParams.append(k, x);
  const res = await fetch(url, {
    method: opts.method ?? 'GET',
    cache: 'no-store', // 항상 최신 내용을 읽기
    headers: {
      Authorization: `Bearer ${token}`,
      ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  if (res.status === 401) {
    clearToken();
    throw new AuthError();
  }
  if (res.status === 204 || res.status === 410) return undefined as T; // 삭제 성공 / 이미 삭제됨
  if (!res.ok) {
    let msg = `${res.status}`;
    try {
      const err = (await res.json()).error;
      msg = err?.message ?? msg;
      if (JSON.stringify(err).includes('SERVICE_DISABLED')) {
        const name = url.hostname.startsWith('sheets') ? 'Google Sheets API' : url.pathname.startsWith('/drive') ? 'Google Drive API' : 'Google Calendar API';
        msg = `구글 콘솔에서 ${name}를 '사용'으로 켜 주세요. 방금 켰다면 몇 분 뒤 다시 시도하세요.`;
      }
    } catch {
      /* ignore */
    }
    throw new Error(`구글 오류: ${msg}`);
  }
  return res.json();
}

/** 저장된 id가 유효하면 그대로, 아니면 같은 이름의 캘린더를 찾거나 새로 만듭니다. */
export async function ensureCalendar(name: string, savedId: string): Promise<string> {
  if (savedId) {
    try {
      await gfetch(`/users/me/calendarList/${encodeURIComponent(savedId)}`);
      return savedId;
    } catch (e) {
      if (e instanceof AuthError) throw e;
    }
  }
  let pageToken: string | undefined;
  do {
    const page = await gfetch('/users/me/calendarList', { query: { pageToken, minAccessRole: 'owner' } });
    const found = (page.items ?? []).find((c: any) => c.summary === name);
    if (found) return found.id;
    pageToken = page.nextPageToken;
  } while (pageToken);
  const created = await gfetch('/calendars', { method: 'POST', body: { summary: name, timeZone: TIME_ZONE } });
  return created.id;
}

export async function getDefaultReminders(calendarId: string): Promise<number[]> {
  const entry = await gfetch(`/users/me/calendarList/${encodeURIComponent(calendarId)}`);
  return (entry.defaultReminders ?? []).map((r: any) => r.minutes as number);
}
