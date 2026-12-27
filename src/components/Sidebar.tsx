import { useEffect, useState } from 'react';
import type { Item } from '../types';
import type { Store } from '../store';
import { addDays, koreanDate, parseLocal, sameDay, startOfDay, timeStr } from '../lib/date';
import { colorHex, DEFAULT_EVENT_COLOR, DEFAULT_TASK_COLOR } from '../lib/colors';

interface Props {
  store: Store;
  rev: number;
  onOpen: (item: Item) => void;
  onToggleDone: (item: Item) => void;
  onError: (e: unknown) => void;
}

/** 오늘 브리핑 + 밀린 할 일 + 다가오는 7일 */
export default function Sidebar({ store, rev, onOpen, onToggleDone, onError }: Props) {
  const [items, setItems] = useState<Item[]>([]);
  const [today, setToday] = useState(() => startOfDay(new Date()));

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
    store
      .list(addDays(today, -30), addDays(today, 8))
      .then((r) => alive && setItems(r))
      .catch(onError);
    return () => {
      alive = false;
    };
  }, [store, rev, today, onError]);

  const tomorrow = addDays(today, 1);
  const onDay = (i: Item, day: Date) => parseLocal(i.start) < addDays(day, 1) && parseLocal(i.end) > day;

  const todayItems = items.filter((i) => onDay(i, today));
  const todayEvents = todayItems.filter((i) => i.type === 'event');
  const todayTasks = todayItems.filter((i) => i.type === 'task');
  const overdue = items.filter((i) => i.type === 'task' && !i.done && parseLocal(i.end) <= today);
  const upcoming = items.filter((i) => parseLocal(i.start) >= tomorrow);
  const upcomingDays = Array.from({ length: 7 }, (_, n) => addDays(today, n + 1))
    .map((day) => ({ day, list: upcoming.filter((i) => sameDay(parseLocal(i.start), day)) }))
    .filter((d) => d.list.length > 0);
  const remaining = todayTasks.filter((t) => !t.done).length;

  const row = (i: Item, showDate = false) => (
    <li key={i.id} className={`row-item ${i.done ? 'is-done' : ''}`}>
      <span
        className="dot"
        style={{ background: colorHex(i.color, i.type === 'task' ? DEFAULT_TASK_COLOR : DEFAULT_EVENT_COLOR) }}
      />
      {i.type === 'task' && (
        <input type="checkbox" checked={i.done} onChange={() => onToggleDone(i)} title="완료 표시" />
      )}
      <button className="link" onClick={() => onOpen(i)}>
        <span className="when">
          {showDate && `${parseLocal(i.start).getMonth() + 1}/${parseLocal(i.start).getDate()} `}
          {i.allDay ? (i.type === 'task' ? '' : '종일') : timeStr(i.start)}
        </span>
        {i.title}
      </button>
    </li>
  );

  return (
    <aside className="sidebar">
      <section className="card briefing">
        <h2>오늘 · {koreanDate(today)}</h2>
        <p className="summary">
          일정 <b>{todayEvents.length}</b>개 · 남은 할 일 <b>{remaining}</b>개
          {overdue.length > 0 && <> · <span className="warn">밀린 할 일 {overdue.length}개</span></>}
        </p>
        {todayEvents.length === 0 && todayTasks.length === 0 && <p className="empty">오늘은 등록된 일정이 없어요.</p>}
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
        {upcomingDays.length === 0 && <p className="empty">예정된 일정이 없어요.</p>}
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
