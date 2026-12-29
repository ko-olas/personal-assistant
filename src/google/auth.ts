import { isApp } from '../lib/platform';
import * as native from './nativeAuth';
import * as web from './webAuth';

/**
 * 구글 로그인 공통 창구. 화면과 API 코드는 이 파일만 부릅니다.
 * - 웹: webAuth.ts (구글 로그인 창, 약 1시간마다 '다시 연결')
 * - 안드로이드 앱: nativeAuth.ts (한 번 허용하면 화면 없이 갱신)
 */
const auth = () => (isApp() ? native : web);

/** 쓸 수 있는 토큰. 다시 연결해야 하면 AuthError, 인터넷 문제면 NetworkError */
export const getToken = (): Promise<string> => auth().getToken();

/** 구글이 토큰을 거절(401)했을 때. 새 토큰으로 다시 시도할 만하면 true */
export const rejectToken = (token: string): Promise<boolean> => auth().rejectToken(token);

/** 가계부(드라이브) 권한까지 허용했는지 */
export const hasLedgerScope = (): boolean => auth().hasLedgerScope();

/** 켜자마자 '다시 연결'이 필요한지. 앱은 조용히 연결해 본 뒤에야 알 수 있어 false */
export const needsSignIn = (): boolean => !isApp() && !web.hasToken();

/**
 * 버튼 클릭 등 사용자 동작 안에서 호출해야 합니다. clientId는 웹에서만 씁니다.
 * selectAccount: 앱에서 이미 허용했더라도 구글 계정 선택 화면을 띄웁니다. 취소하면 이전 연결이 그대로 남습니다.
 */
export const signIn = (clientId: string, selectAccount = false): Promise<void> =>
  isApp() ? native.signIn(selectAccount) : web.signIn(clientId);

export const signOut = (): Promise<void> => auth().signOut();
