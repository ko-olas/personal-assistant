/**
 * 구글 로그인 (Google Identity Services, 브라우저 전용 토큰 방식).
 * 서버 없이 동작하며, 받은 접근 토큰은 약 1시간 유효합니다. 만료되면 '다시 연결' 버튼으로 갱신합니다.
 */

import { AuthError } from './errors';
import { CALENDAR_SCOPE, LEDGER_SCOPE } from './scopes';

/* eslint-disable @typescript-eslint/no-explicit-any */
declare global {
  interface Window {
    google?: any;
  }
}

const SCOPE = `${CALENDAR_SCOPE} ${LEDGER_SCOPE}`;
const TOKEN_KEY = 'pa.google.token.v1';

interface StoredToken {
  access_token: string;
  expires_at: number;
  /** 사용자가 실제로 허용한 권한 */
  scope?: string;
}

let gisPromise: Promise<void> | null = null;

function loadGis(): Promise<void> {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  if (!gisPromise) {
    gisPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client';
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => {
        gisPromise = null;
        reject(new Error('구글 로그인 스크립트를 불러오지 못했습니다. 인터넷 연결을 확인하세요.'));
      };
      document.head.appendChild(s);
    });
  }
  return gisPromise;
}

function validToken(): StoredToken | null {
  try {
    const t: StoredToken = JSON.parse(localStorage.getItem(TOKEN_KEY) || 'null');
    if (t && t.expires_at > Date.now() + 60_000) return t;
  } catch {
    /* ignore */
  }
  return null;
}

export const hasToken = (): boolean => !!validToken();

export async function getToken(): Promise<string> {
  const t = validToken();
  if (!t) throw new AuthError();
  return t.access_token;
}

/** 웹은 화면 없이 새 토큰을 받을 수 없으므로 다시 시도하지 않습니다 */
export async function rejectToken(): Promise<boolean> {
  clearToken();
  return false;
}

export function hasLedgerScope(): boolean {
  return !!validToken()?.scope?.split(' ').includes(LEDGER_SCOPE);
}

function clearToken(): void {
  localStorage.removeItem(TOKEN_KEY);
}

/** 버튼 클릭 등 사용자 동작 안에서 호출해야 팝업이 차단되지 않습니다. */
export async function signIn(clientId: string): Promise<void> {
  if (!clientId) throw new Error('설정에서 구글 OAuth 클라이언트 ID를 먼저 입력하세요.');
  await loadGis();
  return new Promise((resolve, reject) => {
    const client = window.google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: SCOPE,
      callback: (resp: any) => {
        if (resp.error) {
          reject(new Error(`구글 연결 실패: ${resp.error_description || resp.error}`));
          return;
        }
        const t: StoredToken = {
          access_token: resp.access_token,
          expires_at: Date.now() + Number(resp.expires_in || 3600) * 1000,
          scope: resp.scope,
        };
        localStorage.setItem(TOKEN_KEY, JSON.stringify(t));
        resolve();
      },
      error_callback: (err: any) => reject(new Error(`구글 연결 창이 닫혔습니다 (${err?.type ?? 'unknown'})`)),
    });
    client.requestAccessToken({ prompt: '' });
  });
}

export async function signOut(): Promise<void> {
  const t = validToken()?.access_token;
  clearToken();
  if (t && window.google?.accounts?.oauth2) {
    window.google.accounts.oauth2.revoke(t, () => undefined);
  }
}
