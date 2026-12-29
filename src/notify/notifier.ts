import { useEffect, useRef } from 'react';
import type { Item } from '../types';
import type { Store } from '../store';
import type { Settings } from '../settings';
import { addDays, koreanDate, parseLocal, reminderLabel, startOfDay, timeStr, toDateStr } from '../lib/date';

/**
 * PC 알림 담당.
 * - 앱(탭 또는 설치된 앱 창)이 열려 있는 동안 20초마다 확인해 알림 시각이 된 항목을 바탕화면 알림으로 띄웁니다.
 * - 정해진 시각에 하루 한 번 '아침 브리핑' 알림을 띄웁니다.
 * 휴대폰 알림은 구글 캘린더에 저장된 알림 설정을 갤럭시 캘린더가 대신 울려 줍니다.
 */

const FIRED_KEY = 'pa.notify.fired.v1';
const BRIEF_KEY = 'pa.notify.briefing.v1';
/** 앱을 늦게 열었을 때 몇 분 지난 알림까지 띄울지 */
const GRACE_MIN = 10;

export function notificationSupported(): boolean {
  return 'Notification' in window;
}

export async function requestPermission(): Promise<NotificationPermission> {
  if (!notificationSupported()) return 'denied';
  return Notification.requestPermission();
}

export async function showNotification(title: string, body: string, tag?: string): Promise<boolean> {
  if (!notificationSupported() || Notification.permission !== 'granted') return false;
  const icon = `${import.meta.env.BASE_URL}icons/icon-192.png`;
  try {
    const n = new Notification(title, { body, tag, icon });
    n.onclick = () => {
      window.focus();
      n.close();
    };
    return true;
  } catch {
    // 안드로이드 크롬 등은 서비스워커를 통해서만 알림 가능
    const reg = await navigator.serviceWorker?.getRegistration();
    if (!reg) return false;
    await reg.showNotification(title, { body, tag, icon });
    return true;
  }
}

function loadFired(): Record<string, number> {
  try {
    return JSON.parse(localStorage.getItem(FIRED_KEY) || '{}');
  } catch {
    return {};
  }
}

function saveFired(f: Record<string, number>) {
  const cutoff = Date.now() - 3 * 86_400_000;
  for (const k of Object.keys(f)) if (f[k] < cutoff) delete f[k];
  localStorage.setItem(FIRED_KEY, JSON.stringify(f));
}

function describe(i: Item): string {
  const when = i.allDay ? koreanDate(parseLocal(i.start)) : `${koreanDate(parseLocal(i.start))} ${timeStr(i.start)}`;
  return [when, i.location].filter(Boolean).join(' · ');
}

export function briefingText(items: Item[], day: Date): { title: string; body: string } {
  const next = addDays(day, 1);
  const todays = items.filter((i) => parseLocal(i.start) < next && parseLocal(i.end) > day);
  const events = todays.filter((i) => i.type === 'event');
  const tasks = todays.filter((i) => i.type === 'task' && !i.done);
  const overdue = items.filter((i) => i.type === 'task' && !i.done && parseLocal(i.end) <= day);
  const lines = [
    ...events.map((e) => `• ${e.allDay ? '종일' : timeStr(e.start)} ${e.title}`),
    ...tasks.map((t) => `☐ ${t.title}`),
  ];
  if (overdue.length) lines.push(`⚠ 밀린 할 일 ${overdue.length}개`);
  return {
    title: `☀ ${koreanDate(day)} 브리핑 — 일정 ${events.length} · 할 일 ${tasks.length}`,
    body: lines.length ? lines.slice(0, 8).join('\n') : '오늘은 등록된 일정이 없어요. 좋은 하루 보내세요!',
  };
}

/** App에서 한 번 사용하는 훅 */
export function useNotifier(store: Store, settings: Settings, rev: number, onToast: (msg: string) => void) {
  const cache = useRef<Item[]>([]);

  // 저장소(계정)가 바뀌면 이전 항목으로 알리지 않기
  useEffect(() => {
    cache.current = [];
  }, [store]);

  // 항목 캐시: 변경 시 + 5분마다 새로고침
  useEffect(() => {
    let alive = true;
    const load = () => {
      const today = startOfDay(new Date());
      store
        .list(addDays(today, -30), addDays(today, 3))
        .then((r) => {
          if (alive) cache.current = r;
        })
        .catch(() => undefined); // 실패 시 이전 캐시 유지
    };
    load();
    const t = setInterval(load, 5 * 60_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [store, rev]);

  useEffect(() => {
    const tick = () => {
      if (!settings.desktopNotify) return;
      const now = Date.now();
      const fired = loadFired();
      let changed = false;

      for (const i of cache.current) {
        if (i.type === 'task' && i.done) continue;
        const start = parseLocal(i.start).getTime();
        for (const m of i.reminders) {
          const at = start - m * 60_000;
          const key = `${i.id}|${i.start}|${m}`;
          if (at <= now && now - at < GRACE_MIN * 60_000 && !fired[key]) {
            fired[key] = now;
            changed = true;
            const head = i.type === 'task' ? '✅ 할 일' : '📅 일정';
            const title = `${head}: ${i.title}`;
            const body = `${describe(i)} (${reminderLabel(m, i.allDay)})`;
            showNotification(title, body, key);
            onToast(`${title} — ${reminderLabel(m, i.allDay)}`);
          }
        }
      }
      if (changed) saveFired(fired);

      // 아침 브리핑
      if (settings.briefingTime) {
        const today = startOfDay(new Date());
        const [h, mi] = settings.briefingTime.split(':').map(Number);
        const at = new Date(today.getFullYear(), today.getMonth(), today.getDate(), h, mi).getTime();
        if (now >= at && localStorage.getItem(BRIEF_KEY) !== toDateStr(today)) {
          localStorage.setItem(BRIEF_KEY, toDateStr(today));
          const { title, body } = briefingText(cache.current, today);
          showNotification(title, body, 'briefing');
        }
      }
    };
    const first = setTimeout(tick, 3_000); // 캐시 로드 후 첫 확인
    const t = setInterval(tick, 20_000);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, [settings.desktopNotify, settings.briefingTime, onToast]);
}
