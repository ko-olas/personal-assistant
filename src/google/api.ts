import { AuthError, clearToken, getToken } from './auth';
import { TIME_ZONE } from '../lib/date';

const BASE = 'https://www.googleapis.com/calendar/v3';

/* eslint-disable @typescript-eslint/no-explicit-any */
export type GEvent = any;

export async function gfetch<T = any>(
  path: string,
  opts: { method?: string; body?: unknown; query?: Record<string, string | undefined> } = {},
): Promise<T> {
  const token = getToken();
  if (!token) throw new AuthError();
  const url = new URL(BASE + path);
  for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined) url.searchParams.set(k, v);
  const res = await fetch(url, {
    method: opts.method ?? 'GET',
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
      msg = (await res.json()).error?.message ?? msg;
    } catch {
      /* ignore */
    }
    throw new Error(`구글 캘린더 오류: ${msg}`);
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
