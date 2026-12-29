import { useState } from 'react';
import type { Item, ItemInput, ItemType, Repeat, Scope } from '../types';
import { addDays, addMinutes, parseLocal, reminderLabel, toDateStr, toLocalIso } from '../lib/date';
import { useBackToClose } from '../lib/platform';
import { COLORS } from '../lib/colors';
import { ALLDAY_REMINDERS, defaultAllDayReminders, TIMED_REMINDERS } from '../lib/draft';

interface Props {
  /** 수정이면 원래 항목, 새로 만들기면 undefined */
  original?: Item;
  draft: ItemInput;
  defaultReminder: number;
  onSave: (next: ItemInput, scope: Scope) => Promise<void>;
  onDelete?: (scope: Scope) => Promise<void>;
  onClose: () => void;
}

interface Form {
  type: ItemType;
  title: string;
  allDay: boolean;
  startDate: string;
  startTime: string;
  endDate: string;
  endTime: string;
  location: string;
  memo: string;
  reminders: number[];
  color?: string;
  repeat: Repeat;
  done: boolean;
}

const REPEATS: { v: Repeat; label: string }[] = [
  { v: 'none', label: '반복 안 함' },
  { v: 'daily', label: '매일' },
  { v: 'weekly', label: '매주' },
  { v: 'monthly', label: '매월' },
  { v: 'yearly', label: '매년' },
];

function toForm(i: ItemInput): Form {
  const s = parseLocal(i.start);
  const e = parseLocal(i.end);
  const hm = (d: Date) => toLocalIso(d).slice(11, 16);
  return {
    type: i.type,
    title: i.title,
    allDay: i.allDay,
    startDate: toDateStr(s),
    startTime: i.allDay ? '09:00' : hm(s),
    endDate: i.allDay ? toDateStr(addDays(e, -1)) : toDateStr(e), // 종일은 화면에서 '마지막 날' 포함 표기
    endTime: i.allDay ? '10:00' : hm(e),
    location: i.location ?? '',
    memo: i.memo ?? '',
    reminders: i.reminders,
    color: i.color,
    repeat: i.repeat,
    done: i.done,
  };
}

function toInput(f: Form): ItemInput {
  let start: string, end: string;
  if (f.allDay) {
    start = f.startDate;
    const last = f.endDate < f.startDate || f.type === 'task' ? f.startDate : f.endDate;
    end = toDateStr(addDays(parseLocal(last), 1));
  } else {
    const s = parseLocal(`${f.startDate}T${f.startTime}`);
    let e = f.type === 'task' ? addMinutes(s, 30) : parseLocal(`${f.endDate}T${f.endTime}`);
    if (e <= s) e = addMinutes(s, 60);
    start = toLocalIso(s);
    end = toLocalIso(e);
  }
  return {
    type: f.type,
    title: f.title.trim() || (f.type === 'task' ? '할 일' : '새 일정'),
    allDay: f.allDay,
    start,
    end,
    location: f.location.trim() || undefined,
    memo: f.memo.trim() || undefined,
    reminders: [...f.reminders].sort((a, b) => a - b),
    color: f.color,
    repeat: f.repeat,
    done: f.done,
  };
}

export default function ItemEditor({ original, draft, defaultReminder, onSave, onDelete, onClose }: Props) {
  const [f, setF] = useState<Form>(() => toForm(draft));
  const [scope, setScope] = useState<Scope>('this');
  const [busy, setBusy] = useState(false);
  useBackToClose(() => !busy && onClose()); // 저장 중에는 '취소' 버튼처럼 닫지 않음
  const isSeries = !!original?.seriesId;
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((p) => ({ ...p, [k]: v }));

  const reminderOptions = f.allDay ? ALLDAY_REMINDERS : TIMED_REMINDERS;

  const toggleAllDay = (allDay: boolean) =>
    setF((p) => ({ ...p, allDay, reminders: allDay ? defaultAllDayReminders(p.type) : [defaultReminder] }));

  const toggleReminder = (m: number) =>
    set('reminders', f.reminders.includes(m) ? f.reminders.filter((x) => x !== m) : [...f.reminders, m].slice(-5));

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
      onClose();
    } catch {
      /* 오류 메시지는 상위에서 표시 */
    } finally {
      setBusy(false);
    }
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    run(() => onSave(toInput(f), scope));
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form className="modal" onSubmit={submit}>
        <div className="seg">
          {(['event', 'task'] as ItemType[]).map((t) => (
            <button
              type="button"
              key={t}
              className={f.type === t ? 'on' : ''}
              onClick={() => set('type', t)}
            >
              {t === 'event' ? '📅 일정' : '✅ 할 일'}
            </button>
          ))}
        </div>

        <input
          className="title-input"
          autoFocus
          placeholder={f.type === 'task' ? '할 일 제목' : '일정 제목'}
          value={f.title}
          onChange={(e) => set('title', e.target.value)}
        />

        {f.type === 'task' && (
          <label className="row check">
            <input type="checkbox" checked={f.done} onChange={(e) => set('done', e.target.checked)} /> 완료함
          </label>
        )}

        <label className="row check">
          <input type="checkbox" checked={f.allDay} onChange={(e) => toggleAllDay(e.target.checked)} />
          {f.type === 'task' ? '시간 지정 안 함 (그날 중)' : '종일'}
        </label>

        <div className="row">
          <span className="lbl">{f.type === 'task' ? '날짜' : '시작'}</span>
          <input type="date" value={f.startDate} onChange={(e) => {
            const v = e.target.value;
            setF((p) => ({ ...p, startDate: v, endDate: p.endDate < v ? v : p.endDate }));
          }} required />
          {!f.allDay && <input type="time" value={f.startTime} onChange={(e) => set('startTime', e.target.value)} />}
        </div>
        {f.type === 'event' && (
          <div className="row">
            <span className="lbl">종료</span>
            <input type="date" value={f.endDate} min={f.startDate} onChange={(e) => set('endDate', e.target.value)} />
            {!f.allDay && <input type="time" value={f.endTime} onChange={(e) => set('endTime', e.target.value)} />}
          </div>
        )}

        <div className="row">
          <span className="lbl">반복</span>
          <select
            value={f.repeat}
            disabled={isSeries && scope === 'this'}
            onChange={(e) => set('repeat', e.target.value as Repeat)}
          >
            {REPEATS.map((r) => (
              <option key={r.v} value={r.v}>{r.label}</option>
            ))}
          </select>
        </div>

        <div className="row wrap">
          <span className="lbl">알림</span>
          {reminderOptions.map((m) => (
            <button
              type="button"
              key={m}
              className={`chip ${f.reminders.includes(m) ? 'on' : ''}`}
              onClick={() => toggleReminder(m)}
            >
              {reminderLabel(m, f.allDay)}
            </button>
          ))}
        </div>

        <div className="row wrap">
          <span className="lbl">색상</span>
          <button type="button" className={`swatch none ${!f.color ? 'on' : ''}`} title="기본" onClick={() => set('color', undefined)} />
          {COLORS.map((c) => (
            <button
              type="button"
              key={c.id}
              title={c.name}
              className={`swatch ${f.color === c.id ? 'on' : ''}`}
              style={{ background: c.hex }}
              onClick={() => set('color', c.id)}
            />
          ))}
        </div>

        <input placeholder="장소" value={f.location} onChange={(e) => set('location', e.target.value)} />
        <textarea placeholder="메모" rows={3} value={f.memo} onChange={(e) => set('memo', e.target.value)} />

        {isSeries && (
          <div className="row scope">
            <label><input type="radio" checked={scope === 'this'} onChange={() => setScope('this')} /> 이 회차만</label>
            <label><input type="radio" checked={scope === 'series'} onChange={() => setScope('series')} /> 반복 전체</label>
          </div>
        )}

        <div className="actions">
          {onDelete && (
            <button
              type="button"
              className="danger"
              disabled={busy}
              onClick={() => {
                const what = isSeries && scope === 'series' ? '반복 일정 전체를' : '이 항목을';
                if (confirm(`${what} 삭제할까요?`)) run(() => onDelete(scope));
              }}
            >
              삭제
            </button>
          )}
          <span className="spacer" />
          <button type="button" onClick={onClose} disabled={busy}>취소</button>
          <button type="submit" className="primary" disabled={busy}>{busy ? '저장 중…' : '저장'}</button>
        </div>
      </form>
    </div>
  );
}
