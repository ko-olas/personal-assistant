import { useEffect, useRef, useState } from 'react';
import type { Item } from '../types';
import type { Store } from '../store';
import { addDays, koreanDate, parseLocal, sameDay, startOfDay, timeStr } from '../lib/date';
import { colorHex, DEFAULT_EVENT_COLOR, DEFAULT_TASK_COLOR } from '../lib/colors';

interface Props {
  store: Store;
  rev: number;
  /** 내용을 불러오지 못한 상태. '일정이 없어요'라고 잘못 말하지 않기 위한 값 */
  unknown: boolean;
  onRefresh: () => void;
  onOpen: (item: Item) => void;
  onToggleDone: (item: Item) => void | Promise<void>;
  onError: (e: unknown) => void;
}

/** 밀린 할 일을 찾는 기간(일) */
const OVERDUE_DAYS = 365;

/** 밀린 할 일. 같은 반복은 가장 최근 회차만, 그 뒤 회차를 이미 끝냈다면 빼고 보여 줍니다 */
export function overdueTasks(items: Item[], today: Date): Item[] {
  const tomorrow = addDays(today, 1);
  const latest = new Map<string, Item>();
  const doneAt = new Map<string, string>(); // 제목 → 마지막으로 끝낸 회차. 로컬 저장소는 끝낸 회차를 반복에서 떼어 내므로 제목으로 찾습니다
  for (const i of items) {
    if (i.type !== 'task' || parseLocal(i.start) >= tomorrow) continue;
    if (i.done) {
      if (i.start > (doneAt.get(i.title) ?? '')) doneAt.set(i.title, i.start);
    } else if (parseLocal(i.end) <= today) {
      const key = i.seriesId ?? i.id;
      if (i.start > (latest.get(key)?.start ?? '')) latest.set(key, i);
    }
  }
  return [...latest.values()]
    .filter((i) => !i.seriesId || i.start > (doneAt.get(i.title) ?? ''))
    .sort((a, b) => a.start.localeCompare(b.start));
}

/** 오늘 브리핑 + 밀린 할 일 + 다가오는 7일 */
export default function Sidebar({ store, rev, unknown, onRefresh, onOpen, onToggleDone, onError }: Props) {
  /** 마지막으로 읽은 내용. 다른 저장소에서 읽은 것은 쓰지 않습니다 */
  const [read, setRead] = useState<{ store: Store; items: Item[] } | null>(null);
  const [state, setState] = useState<'loading' | 'ok' | 'failed'>('loading');
  const [today, setToday] = useState(() => startOfDay(new Date()));
  const [again, setAgain] = useState(0);
  /** 누르는 즉시 보여 줄 완료 표시. 저장이 끝나고 새로 읽으면 지웁니다 */
  const [marks, setMarks] = useState<Record<string, boolean>>({});
  /** 저장이 끝났거나 실패해, 다음에 읽은 내용으로 바꿀 항목 */
  const settled = useRef(new Set<string>());

  // 자정이 지나면 날짜 갱신
  useEffect(() => {
    const t = setInterval(() => {
      const d = startOfDay(new Date());
      if (d.getTime() !== today.getTime()) setToday(d);
    }, 60_000);
    return () => clearInterval(t);
  }, [today]);

  useEffect(() => {
    let alive = true;
    const finished = [...settled.current];
    const end = (next: 'ok' | 'failed') => {
      setState(next);
      if (!finished.length) return;
      finished.forEach((id) => settled.current.delete(id));
      setMarks((m) => Object.fromEntries(Object.entries(m).filter(([id]) => !finished.includes(id))));
    };
    setState('loading');
    store
      .list(addDays(today, -OVERDUE_DAYS), addDays(today, 8))
      .then((items) => {
        if (!alive) return;
        setRead({ store, items });
        end('ok');
      })
      .catch((e) => {
        if (alive) end('failed');
        onError(e);
      });
    return () => {
      alive = false;
    };
  }, [store, rev, again, today, onError]);

  const toggle = async (i: Item) => {
    if (i.id in marks) return; // 저장 중에 또 누르면 두 번 저장됨
    setMarks((m) => ({ ...m, [i.id]: !i.done }));
    try {
      await onToggleDone(i);
      settled.current.add(i.id);
      setAgain((n) => n + 1);
    } catch {
      setMarks(({ [i.id]: _, ...rest }) => rest);
    }
  };

  const items = read?.store === store ? read.items : null;
  const isDone = (i: Item) => marks[i.id] ?? i.done;
  const head = (
    <div className="card-head">
      <h2>오늘 · {koreanDate(today)}</h2>
      <button type="button" className="refresh" onClick={onRefresh} disabled={state === 'loading'} aria-label="새로고침" title="새로고침">↻</button>
    </div>
  );

  if (!items) {
    return (
      <aside className="sidebar">
        <section className="card briefing">
          {head}
          <p className="empty" role="status">
            {state === 'loading' && !unknown ? '불러오는 중…' : '일정을 아직 불러오지 못했어요.'}
          </p>
        </section>
      </aside>
    );
  }

  const tomorrow = addDays(today, 1);
  const onDay = (i: Item, day: Date) => parseLocal(i.start) < addDays(day, 1) && parseLocal(i.end) > day;

  const todayItems = items.filter((i) => onDay(i, today));
  const todayEvents = todayItems.filter((i) => i.type === 'event');
  const todayTasks = todayItems.filter((i) => i.type === 'task');
  const overdue = overdueTasks(items, today);
  const overdueLeft = overdue.filter((i) => !isDone(i)).length;
  const upcoming = items.filter((i) => parseLocal(i.start) >= tomorrow);
  const upcomingDays = Array.from({ length: 7 }, (_, n) => addDays(today, n + 1))
    .map((day) => ({ day, list: upcoming.filter((i) => sameDay(parseLocal(i.start), day)) }))
    .filter((d) => d.list.length > 0);
  const remaining = todayTasks.filter((t) => !isDone(t)).length;
  /** 지금 보이는 내용이 최신인지 모름 */
  const stale = unknown || state === 'failed';

  const dateText = (i: Item) => {
    const d = parseLocal(i.start);
    return `${d.getFullYear() === today.getFullYear() ? '' : `${d.getFullYear()}/`}${d.getMonth() + 1}/${d.getDate()} `;
  };

  const row = (i: Item, showDate = false) => (
    <li key={i.id} className={`row-item ${isDone(i) ? 'is-done' : ''}`}>
      <span
        className="dot"
        style={{ background: colorHex(i.color, i.type === 'task' ? DEFAULT_TASK_COLOR : DEFAULT_EVENT_COLOR) }}
      />
      {i.type === 'task' && (
        <label className="tick" title="완료 표시">
          <input type="checkbox" checked={isDone(i)} onChange={() => toggle(i)} aria-label={`${i.title} 완료`} />
        </label>
      )}
      <button className="link" onClick={() => onOpen(i)}>
        <span className="when">
          {showDate && dateText(i)}
          {i.allDay ? (i.type === 'task' ? '' : '종일') : timeStr(i.start)}
          {showDate && i.seriesId && ' 반복'}
        </span>
        {i.title}
      </button>
    </li>
  );

  return (
    <aside className="sidebar">
      <section className="card briefing">
        {head}
        {stale && <p className="empty" role="status">새 내용을 불러오지 못했어요. 전에 읽은 내용이에요.</p>}
        <p className="summary">
          일정 <b>{todayEvents.length}</b>개 · 남은 할 일 <b>{remaining}</b>개
          {overdueLeft > 0 && <> · <span className="warn">밀린 할 일 {overdueLeft}개</span></>}
        </p>
        {!stale && todayEvents.length === 0 && todayTasks.length === 0 && <p className="empty">오늘은 등록된 일정이 없어요.</p>}
        <ul>
          {todayEvents.map((i) => row(i))}
          {todayTasks.map((i) => row(i))}
        </ul>
      </section>

      {overdue.length > 0 && (
        <section className="card overdue">
          <h2 className="warn">⚠ 밀린 할 일</h2>
          <ul>{overdue.map((i) => row(i, true))}</ul>
        </section>
      )}

      <section className="card">
        <h2>다가오는 7일</h2>
        {!stale && upcomingDays.length === 0 && <p className="empty">예정된 일정이 없어요.</p>}
        {upcomingDays.map(({ day, list }) => (
          <div key={day.getTime()}>
            <h3>{sameDay(day, tomorrow) ? '내일 · ' : ''}{koreanDate(day)}</h3>
            <ul>{list.map((i) => row(i))}</ul>
          </div>
        ))}
      </section>
    </aside>
  );
}
