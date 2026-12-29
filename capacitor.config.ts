import type { CapacitorConfig } from '@capacitor/cli';

/** 안드로이드 앱(Capacitor) 설정. 웹 파일(dist)을 앱 안에 통째로 넣으며, 원격 주소는 쓰지 않습니다. */
const config: CapacitorConfig = {
  appId: 'io.github.koolas.assistant',
  appName: '일정 비서',
  webDir: 'dist',
  plugins: {
    SystemBars: {
      // 화면이 항상 밝은 색이라, 폰이 다크 모드여도 상태바 글자는 어둡게
      style: 'LIGHT',
      // index.html의 viewport-fit=cover와 맞춤. 여백은 styles.css의 .native 규칙이 줍니다
      initialViewportFitValueHint: 'cover',
    },
  },
};

export default config;
