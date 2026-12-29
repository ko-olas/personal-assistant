import { useState } from 'react';
import type { Settings } from '../settings';
import { reminderLabel } from '../lib/date';
import { TIMED_REMINDERS } from '../lib/draft';
import { APP_GOOGLE_NOTICE, isApp, useBackToClose } from '../lib/platform';
import { notificationSupported, requestPermission, showNotification } from '../notify/notifier';

interface Props {
  settings: Settings;
  connecting: boolean;
  onChange: (s: Settings) => void;
  onConnect: (s: Settings) => void;
  onDisconnect: () => void;
  onExport: () => void;
  onClose: () => void;
}

export default function SettingsDialog({ settings, connecting, onChange, onConnect, onDisconnect, onExport, onClose }: Props) {
  const [s, setS] = useState(settings);
  const [perm, setPerm] = useState(notificationSupported() ? Notification.permission : 'denied');
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setS((p) => ({ ...p, [k]: v }));
  const connected = settings.mode === 'google';
  const app = isApp();
  useBackToClose(onClose);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal settings">
        <h2>설정</h2>

        <section>
          <h3>구글 캘린더 연결 {connected && <span className="badge ok">연결됨</span>}</h3>
          {app ? (
            <p className="help">
              {APP_GOOGLE_NOTICE} 그때까지 앱에 적은 내용은 이 폰에만 저장되고, 앱을 지우면 함께 사라져요.
            </p>
          ) : (
            <>
              <p className="help">
                연결하면 모든 일정·할 일이 구글 캘린더의 「{s.calendarName}」 캘린더에 저장되어 갤럭시 캘린더와 자동 동기화됩니다.
                클라이언트 ID 발급 방법은 프로젝트 폴더의 <code>docs/구글-연결-가이드.md</code>를 참고하세요.
              </p>
              <label className="field">
                OAuth 클라이언트 ID
                <input
                  value={s.googleClientId}
                  placeholder="xxxxxxxx.apps.googleusercontent.com"
                  onChange={(e) => set('googleClientId', e.target.value.trim())}
                  disabled={connected}
                />
              </label>
              <label className="field">
                캘린더 이름
                <input value={s.calendarName} onChange={(e) => set('calendarName', e.target.value)} disabled={connected} />
              </label>
              <div className="actions">
                {connected ? (
                  <button className="danger" onClick={onDisconnect}>연결 해제 (로컬 모드로)</button>
                ) : (
                  <button className="primary" disabled={!s.googleClientId || connecting} onClick={() => onConnect(s)}>
                    {connecting ? '연결 중…' : '구글 계정 연결'}
                  </button>
                )}
              </div>
            </>
          )}
        </section>

        <section>
          <h3>알림</h3>
          <label className="row check">
            <input type="checkbox" checked={s.desktopNotify} onChange={(e) => set('desktopNotify', e.target.checked)} />
            {app ? '알림 시각에 앱 화면 안에 안내 표시 (앱이 열려 있을 때)' : 'PC 바탕화면 알림 사용 (앱이 열려 있을 때)'}
          </label>
          {app ? (
            <p className="help">폰 알림과 아침 브리핑은 다음 단계에서 지원할 예정이에요. 지금은 앱을 닫으면 알림이 울리지 않아요.</p>
          ) : (
            <>
              <div className="row">
                <span>알림 권한: <b>{perm === 'granted' ? '허용됨' : perm === 'denied' ? '차단됨' : '아직 안 정함'}</b></span>
                {perm !== 'granted' && (
                  <button onClick={async () => setPerm(await requestPermission())}>알림 허용하기</button>
                )}
                <button
                  onClick={async () => {
                    const ok = await showNotification('🔔 테스트 알림', '알림이 정상적으로 동작합니다.', 'test');
                    if (!ok) alert('알림을 띄우지 못했습니다. 브라우저/Windows 알림 권한을 확인하세요.');
                  }}
                >
                  테스트
                </button>
              </div>
              {perm === 'denied' && (
                <p className="help warn">브라우저 주소창 왼쪽 자물쇠 아이콘 → 사이트 설정 → 알림을 '허용'으로 바꿔 주세요.</p>
              )}
              <label className="field">
                아침 브리핑 시각 (비우면 끔)
                <input type="time" value={s.briefingTime} onChange={(e) => set('briefingTime', e.target.value)} />
              </label>
            </>
          )}
          <label className="field">
            새 일정 기본 알림
            <select value={s.defaultReminder} onChange={(e) => set('defaultReminder', Number(e.target.value))}>
              {TIMED_REMINDERS.map((m) => (
                <option key={m} value={m}>{reminderLabel(m, false)}</option>
              ))}
            </select>
          </label>
        </section>

        <section>
          <h3>데이터</h3>
          {app ? (
            <p className="help">일정 내보내기(JSON)는 아직 앱에서 지원하지 않아요.</p>
          ) : (
            <button onClick={onExport}>앞뒤 1년 일정 내보내기 (JSON)</button>
          )}
          <p className="help">앱 버전: {__BUILD_TIME__}</p>
        </section>

        <div className="actions">
          <span className="spacer" />
          <button onClick={onClose}>닫기</button>
          <button
            className="primary"
            onClick={() => {
              onChange({ ...settings, desktopNotify: s.desktopNotify, briefingTime: s.briefingTime, defaultReminder: s.defaultReminder, googleClientId: s.googleClientId, calendarName: s.calendarName });
              onClose();
            }}
          >
            저장
          </button>
        </div>
      </div>
    </div>
  );
}
