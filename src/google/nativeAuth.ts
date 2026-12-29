import { registerPlugin } from '@capacitor/core';
import { AuthError, CanceledError, ConnectError, NetworkError } from './errors';
import { CALENDAR_SCOPE, LEDGER_SCOPE } from './scopes';

/**
 * 안드로이드 앱의 구글 로그인 (GoogleAuthPlugin.java → 구글 AuthorizationClient).
 * 한 번 허용하면 이후에는 화면 없이 토큰을 받습니다. 토큰은 메모리에만 두고 저장하지 않습니다.
 */
interface GoogleAuthPlugin {
  authorize(o: { scopes: string[]; interactive: boolean; selectAccount?: boolean }): Promise<
    { status: 'ok'; accessToken: string; grantedScopes: string[] } | { status: 'needsConsent' }
  >;
  clearToken(o: { token: string }): Promise<void>;
}

const plugin = registerPlugin<GoogleAuthPlugin>('GoogleAuth');

const ALL_SCOPES = [CALENDAR_SCOPE, LEDGER_SCOPE];
/** 남은 수명을 알 수 없으므로 잠깐만 재사용하고 다시 물어봅니다 */
const REUSE_MS = 5 * 60_000;

interface Token {
  value: string;
  scopes: string[];
  at: number;
}

let current: Token | null = null;
let pending: Promise<Token> | null = null;
/** 연결·해제할 때마다 바뀜. 그 전에 시작한 요청의 늦은 결과를 버리는 데 씁니다 */
let session = 0;
/** 구글이 거절한 토큰. 기기 보관함에서 같은 것이 또 나오면 쓰지 않습니다 */
const rejected = new Set<string>();

/** 종류는 code로만 판단합니다. 메시지는 플러그인이 적어 준 것을 보여 줍니다(원인을 찾을 구글 코드 번호 포함) */
function toError(e: unknown): Error {
  const { code, message } = (e ?? {}) as { code?: string; message?: string };
  switch (code) {
    case 'CANCELED':
      return new CanceledError();
    case 'NETWORK':
      return new NetworkError();
    case 'CONFIG':
      return new ConnectError(message || '구글 설정이 앱과 맞지 않아요. 구글 설정의 패키지 이름과 SHA-1을 확인해 주세요.');
    default: // 약속에 없는 code(플러그인 없음 등)의 메시지는 영어라 보여 주지 않습니다
      return new ConnectError((code === 'UNKNOWN' && message) || '구글에 연결하지 못했어요. 잠시 뒤 다시 시도해 주세요.');
  }
}

/** 허용이 필요하면 null */
async function authorize(scopes: string[], interactive: boolean, selectAccount = false): Promise<Token | null> {
  try {
    const r = await plugin.authorize({ scopes, interactive, ...(selectAccount ? { selectAccount } : {}) });
    return r.status === 'ok' ? { value: r.accessToken, scopes: r.grantedScopes ?? [], at: Date.now() } : null;
  } catch (e) {
    throw toError(e);
  }
}

/** 기기 보관함에서 지우기. 인터넷 문제만 알리고, 나머지는 새로 받을 때 드러납니다 */
async function forget(token: string): Promise<void> {
  try {
    await plugin.clearToken({ token });
  } catch (e) {
    const err = toError(e);
    if (err instanceof NetworkError) throw err;
  }
}

async function silent(): Promise<Token> {
  // 드라이브만 거부했다면 전체 요청은 '허용 필요'가 되므로, 일정 권한만으로 한 번 더 받아 봅니다
  const ask = async () => (await authorize(ALL_SCOPES, false)) ?? (await authorize([CALENDAR_SCOPE], false));
  let t = await ask();
  if (t && rejected.has(t.value)) {
    await forget(t.value);
    t = await ask();
  }
  if (!t) throw new AuthError('구글 연결을 다시 허용해 주세요.');
  return t;
}

export async function getToken(): Promise<string> {
  if (current && Date.now() - current.at < REUSE_MS) return current.value;
  if (!pending) {
    const mine = session;
    const p = silent().then((t) => {
      if (mine === session) current = t;
      return t;
    });
    const done = () => {
      if (pending === p) pending = null;
    };
    p.then(done, done);
    pending = p;
  }
  return (await pending).value;
}

export async function rejectToken(token: string): Promise<boolean> {
  rejected.add(token);
  if (current?.value === token) current = null;
  await forget(token);
  return true;
}

export const hasLedgerScope = (): boolean => !!current?.scopes.includes(LEDGER_SCOPE);

export async function signIn(selectAccount = false): Promise<void> {
  const mine = ++session;
  pending = null;
  const t = await authorize(ALL_SCOPES, true, selectAccount);
  if (mine !== session) return;
  if (!t) throw new AuthError('구글 연결을 다시 허용해 주세요.');
  if (!t.scopes.includes(CALENDAR_SCOPE)) {
    await forget(t.value);
    throw new Error('구글 캘린더 권한이 허용되지 않았어요. 다시 연결하면서 캘린더 권한을 허용해 주세요.');
  }
  // 화면이 떠 있는 동안 시작한 조용한 요청이 늦게 끝나 이전 계정 토큰을 되살리지 않게 합니다
  session++;
  pending = null;
  current = t;
}

/** 이 폰의 토큰만 지웁니다. 구글 권한까지 취소하면 웹 연결도 끊길 수 있어 하지 않습니다 */
export async function signOut(): Promise<void> {
  const t = current;
  session++;
  current = null;
  pending = null;
  if (t) await forget(t.value).catch(() => undefined);
}
