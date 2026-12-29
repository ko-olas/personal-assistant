import type { StoreMode } from '../settings';

/** 앱에서 구글 연결 상태가 바뀔 때의 규칙 */

/** 구글에 연결한 적이 있는지 (연결을 풀어도 남습니다) */
const LINKED_KEY = 'pa.google.linked.v1';
export const rememberLinked = () => localStorage.setItem(LINKED_KEY, '1');
export const everLinked = (): boolean => localStorage.getItem(LINKED_KEY) === '1';

/**
 * 캘린더를 못 찾았다는 질문을 취소했을 때.
 * 구글로 쓰던 중이고 계정을 바꾸지 않았다면 연결을 유지한 채 멈춥니다(blocked).
 * 로컬 모드로 바꾸면 이후 일정이 사용자 모르게 폰에만 저장되기 때문입니다.
 */
export const afterCancel = (mode: StoreMode, switched: boolean): 'blocked' | 'local' =>
  mode === 'google' && !switched ? 'blocked' : 'local';

/** 전에 구글을 쓰다가 로컬 모드가 되었는지: 폰에만 저장된다는 것을 계속 알립니다 */
export const localOnlyWarning = (app: boolean, mode: StoreMode): boolean => app && mode === 'local' && everLinked();
