import { useEffect, useState } from 'react';
import type { Item } from '../types';
import type { Store } from '../store';
import { addDays, koreanDate, parseLocal, startOfDay, timeStr } from '../lib/date';
import { colorHex, DEFAULT_EVENT_COLOR, DEFAULT_TASK_COLOR } from '../lib/colors';

interface Props {
  store: Store;
  rev: number;
  onOpen: (item: Item) => void;
  onToggleDone: (item: Item) => void;
  onQuickAddTask: (title: string) => void;
  onError: (e: unknown) => void;
}

/** 오늘 브리핑 + 할 일 목록 */
export default function Sidebar({ store, rev, onOpen, onToggleDone, onQuickAddTask, onError }: Props) {
  const [items, setItems] = useState<Item[]>([]);
  const [quick, setQuick] = useState('');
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
  const upcoming = items.filter((i) => i.type === 'task' && parseLocal(i.start) >= tomorrow);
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

      <section className="card">
        <h2>할 일</h2>
        <form
          className="quick"
          onSubmit={(e) => {
            e.preventDefault();
            if (quick.trim()) {
              onQuickAddTask(quick.trim());
              setQuick('');
            }
          }}
        >
          <input placeholder="오늘 할 일 빠르게 추가 (Enter)" value={quick} onChange={(e) => setQuick(e.target.value)} />
        </form>
        {overdue.length > 0 && (
          <>
            <h3 className="warn">밀린 할 일</h3>
            <ul>{overdue.map((i) => row(i, true))}</ul>
          </>
        )}
        <h3>다가오는 7일</h3>
        {upcoming.length === 0 ? <p className="empty">예정된 할 일이 없어요.</p> : (
          <ul>{upcoming.map((i) => row(i, true))}</ul>
        )}
      </section>
    </aside>
  );
}
