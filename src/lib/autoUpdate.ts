import { pendingRequests } from '../google/api';
import { isApp } from './platform';

const CHECK_EVERY = 60_000;

/** 적던 글, 열린 창, 저장 중인 작업이 없을 때만 새로고침해도 안전합니다 */
export function isIdle(doc: Document = document): boolean {
  if (pendingRequests() > 0 || doc.querySelector('.modal')) return false;
  const typed = 'input:not([type=date]):not([type=time]):not([type=checkbox]), textarea';
  return [...doc.querySelectorAll<HTMLInputElement>(typed)].every((el) => !el.value.trim());
}

/**
 * 새 버전이 배포되면 켜져 있던 화면도 새 버전으로 바꿉니다.
 * 휴대폰에서는 앱이 며칠씩 살아 있어, 이렇게 하지 않으면 예전 코드가 계속 저장을 합니다.
 */
export function startAutoUpdate() {
  if (isApp()) return; // 앱은 웹 파일이 앱 안에 들어 있어 새 앱을 설치해야 바뀝니다
  const sw = navigator.serviceWorker;
  if (!sw) return;

  let hadController = !!sw.controller;
  sw.addEventListener('controllerchange', () => {
    if (!hadController) {
      hadController = true; // 첫 설치
      return;
    }
    const timer = setInterval(() => {
      if (!isIdle()) return;
      clearInterval(timer);
      location.reload();
    }, 500);
  });

  let last = 0;
  const check = async () => {
    if (document.visibilityState !== 'visible' || Date.now() - last < CHECK_EVERY) return;
    last = Date.now();
    try {
      await (await sw.getRegistration())?.update();
    } catch {
      /* 오프라인이면 다음에 다시 확인 */
    }
  };
  document.addEventListener('visibilitychange', check);
  window.addEventListener('focus', check);
  setInterval(check, 10 * CHECK_EVERY);
  check();
}
