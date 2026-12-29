import { useEffect, useRef } from 'react';
import { Capacitor } from '@capacitor/core';
import { App } from '@capacitor/app';

/** 안드로이드 앱(Capacitor) 안이면 true, 웹 브라우저·PWA면 false */
export const isApp = (): boolean => Capacitor.isNativePlatform();

/** '이 PC에만 저장' 같은 문구에 쓰는 기기 이름 */
export const deviceName = (): string => (isApp() ? '폰' : 'PC');

/** 구글 로그인 창은 앱 안의 웹 화면에서 막혀 있습니다 */
export const APP_GOOGLE_NOTICE = '앱에서의 구글 연결은 다음 단계에서 지원할 예정이에요.';

/** 열린 창을 닫는 함수들. 마지막에 열린 창이 맨 뒤 */
const openDialogs: (() => void)[] = [];

export function addDialog(close: () => void): () => void {
  openDialogs.push(close);
  return () => {
    const i = openDialogs.lastIndexOf(close);
    if (i >= 0) openDialogs.splice(i, 1);
  };
}

/** 맨 위에 열린 창 하나를 닫습니다. 닫을 창이 없으면 false */
export function closeTopDialog(doc: Document = document): boolean {
  const close = openDialogs.at(-1);
  if (close) {
    close();
    return true;
  }
  // 월 보기의 '+n개'를 눌렀을 때 FullCalendar가 띄우는 작은 창
  const popover = doc.querySelector<HTMLElement>('.fc-popover-close');
  popover?.click();
  return !!popover;
}

/** 창(모달) 컴포넌트에서 사용: 열려 있는 동안 뒤로가기 버튼으로 닫히게 합니다 */
export function useBackToClose(onClose: () => void) {
  const latest = useRef(onClose);
  useEffect(() => {
    latest.current = onClose;
  });
  useEffect(() => addDialog(() => latest.current()), []);
}

/** 앱에서만 필요한 준비. 웹에서는 아무 일도 하지 않습니다 */
export function startApp() {
  if (!isApp()) return;
  document.documentElement.classList.add('native'); // 상태바·하단 바 여백 (styles.css)
  App.addListener('backButton', () => {
    if (!closeTopDialog()) App.minimizeApp();
  });
}
