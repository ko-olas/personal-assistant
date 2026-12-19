/**
 * 구글 로그인 (Google Identity Services, 브라우저 전용 토큰 방식).
 * 서버 없이 동작하며, 받은 접근 토큰은 약 1시간 유효합니다. 만료되면 '다시 연결' 버튼으로 갱신합니다.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
declare global {
  interface Window {
    google?: any;
  }
}

export const SCOPE = 'https://www.googleapis.com/auth/calendar';
const TOKEN_KEY = 'pa.google.token.v1';

interface StoredToken {
  access_token: string;
  expires_at: number;
}

export class AuthError extends Error {
  constructor(message = '구글 연결이 만료되었습니다. 다시 연결해 주세요.') {
    super(message);
    this.name = 'AuthError';
  }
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

export function getToken(): string | null {
  try {
    const t: StoredToken = JSON.parse(localStorage.getItem(TOKEN_KEY) || 'null');
    if (t && t.expires_at > Date.now() + 60_000) return t.access_token;
  } catch {
    /* ignore */
  }
  return null;
}

export function clearToken(): void {
  localStorage.removeItem(TOKEN_KEY);
}

/** 버튼 클릭 등 사용자 동작 안에서 호출해야 팝업이 차단되지 않습니다. */
export async function signIn(clientId: string): Promise<string> {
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
        };
        localStorage.setItem(TOKEN_KEY, JSON.stringify(t));
        resolve(t.access_token);
      },
      error_callback: (err: any) => reject(new Error(`구글 연결 창이 닫혔습니다 (${err?.type ?? 'unknown'})`)),
    });
    client.requestAccessToken({ prompt: '' });
  });
}

export async function signOut(): Promise<void> {
  const t = getToken();
  clearToken();
  if (t && window.google?.accounts?.oauth2) {
    window.google.accounts.oauth2.revoke(t, () => undefined);
  }
}
