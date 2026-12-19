export type StoreMode = 'local' | 'google';

export interface Settings {
  mode: StoreMode;
  /** 구글 클라우드 콘솔에서 발급받은 OAuth 클라이언트 ID */
  googleClientId: string;
  /** 이 앱이 사용하는 개인 캘린더 이름 (구글 캘린더에 이 이름으로 생성됨) */
  calendarName: string;
  /** 찾거나 만든 캘린더의 id (자동 저장) */
  calendarId: string;
  /** 아침 브리핑 시각 'HH:mm' (빈 값이면 끔) */
  briefingTime: string;
  /** 새 일정 기본 알림(분 전) */
  defaultReminder: number;
  /** PC 알림 사용 */
  desktopNotify: boolean;
}

const KEY = 'pa.settings.v1';

export const DEFAULT_SETTINGS: Settings = {
  mode: 'local',
  // 배포 시 빌드 환경변수로 넣어 두면 새 기기에서 입력할 필요가 없습니다 (클라이언트 ID는 비밀값이 아님)
  googleClientId: import.meta.env.VITE_GOOGLE_CLIENT_ID ?? '',
  calendarName: '개인 비서',
  calendarId: '',
  briefingTime: '08:00',
  defaultReminder: 10,
  desktopNotify: true,
};

export function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const saved = { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
      if (!saved.googleClientId) saved.googleClientId = DEFAULT_SETTINGS.googleClientId;
      return saved;
    }
  } catch {
    /* 손상된 설정은 무시 */
  }
  return { ...DEFAULT_SETTINGS };
}

export function saveSettings(s: Settings): void {
  localStorage.setItem(KEY, JSON.stringify(s));
}
