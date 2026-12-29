import { useRef, useState } from 'react';
import type { Item, ItemInput, ItemType, Repeat, Scope } from '../types';
import { addDays, addMinutes, parseLocal, reminderLabel, toDateStr, toLocalIso } from '../lib/date';
import { failText } from '../google/errors';
import { useBackToClose } from '../lib/platform';
import { COLORS } from '../lib/colors';
import { ALLDAY_REMINDERS, defaultAllDayReminders, TIMED_REMINDERS } from '../lib/draft';

interface Props {
  /** 수정이면 원래 항목, 새로 만들기면 undefined */
  original?: Item;
  draft: ItemInput;
  defaultReminder: number;
  /** 구글 연결이 만료되어 저장할 수 없는 상태 */
  needsReconnect: boolean;
  onReconnect: () => void;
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
    const last = f.type === 'task' ? f.startDate : f.endDate;
    end = toDateStr(addDays(parseLocal(last), 1));
  } else {
    const s = parseLocal(`${f.startDate}T${f.startTime}`);
    const e = f.type === 'task' ? addMinutes(s, 30) : parseLocal(`${f.endDate}T${f.endTime}`);
    start = toLocalIso(s);
    end = toLocalIso(e);
  }
  return {
    type: f.type,
    title: f.title.trim(),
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

/** 날짜 칸에 연도를 치는 중에는 0002-01-05처럼 들어오므로 1000년부터 완성된 날짜로 봅니다 */
const okDate = (v: string) => /^[1-9]\d{3}-/.test(v);

/** 저장할 수 없는 이유. 없으면 빈 값 */
function problem(f: Form, first: Form): string {
  if (!f.title.trim()) return '제목을 적어 주세요.';
  if (!okDate(f.startDate) || (f.type === 'event' && !okDate(f.endDate))) return '날짜를 끝까지 적어 주세요.';
  if (!f.allDay && (!f.startTime || (f.type === 'event' && !f.endTime))) return '시각을 정해 주세요.';
  if (f.type === 'task') return '';
  if (f.allDay) return f.endDate < f.startDate ? '종료 날짜가 시작 날짜보다 빨라요. 종료를 고쳐 주세요.' : '';
  const s = `${f.startDate}T${f.startTime}`;
  const e = `${f.endDate}T${f.endTime}`;
  // 구글에서 만든 길이 0인 일정은 그대로 둘 수 있게 합니다
  const keptZero = !first.allDay && first.type === 'event' && first.startDate === first.endDate && first.startTime === first.endTime;
  if (e < s) return '종료가 시작보다 빨라요. 종료를 고쳐 주세요.';
  return e === s && !keptZero ? '시작과 종료가 같아요. 종료를 고쳐 주세요.' : '';
}

export default function ItemEditor({
  original, draft, defaultReminder, needsReconnect, onReconnect, onSave, onDelete, onClose,
}: Props) {
  const [first] = useState<Form>(() => toForm(draft));
  const [f, setF] = useState<Form>(first);
  /** 마지막으로 온전했던 시작 날짜·시각. 여기서 움직인 만큼 종료도 옮깁니다 */
  const lastStart = useRef({ date: first.startDate, time: first.startTime });
  const [openedAt] = useState(() => Date.now());
  const [invalid, setInvalid] = useState('');
  const titleRef = useRef<HTMLInputElement>(null);
  const [scope, setScope] = useState<Scope>('this');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState('');
  /** 바뀐 내용이 있거나, 빠른 추가에서 적어 온 새 항목이면 묻고 닫습니다 */
  const dirty = JSON.stringify(f) !== JSON.stringify(first) || (!original && !!first.title);
  const leave = () => {
    if (busy) return; // 저장 중에는 '취소' 버튼처럼 닫지 않음
    if (!dirty || confirm('적은 내용을 버릴까요?')) onClose();
  };
  useBackToClose(leave);
  const isSeries = !!original?.seriesId;
  /** 반복 일정인데 규칙을 읽지 못함. '반복 안 함'으로 보이면 오해하므로 따로 표시 */
  const repeatUnknown = isSeries && original?.repeat === 'none';
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((p) => ({ ...p, [k]: v }));

  const reminderOptions = f.allDay ? ALLDAY_REMINDERS : TIMED_REMINDERS;

  /** 시작을 옮기면 길이가 그대로이도록 종료도 같이 옮깁니다 */
  const moveStart = (part: { startDate?: string; startTime?: string }) => {
    const next = { ...f, ...part };
    if (okDate(next.startDate) && next.startTime) {
      const old = parseLocal(`${lastStart.current.date}T${lastStart.current.time}`);
      const now = parseLocal(`${next.startDate}T${next.startTime}`);
      if (okDate(next.endDate) && next.endTime) {
        const end = toLocalIso(new Date(parseLocal(`${next.endDate}T${next.endTime}`).getTime() + now.getTime() - old.getTime()));
        next.endDate = end.slice(0, 10);
        next.endTime = end.slice(11, 16);
      }
      lastStart.current = { date: next.startDate, time: next.startTime };
    }
    setF(next);
  };

  const toggleAllDay = (allDay: boolean) =>
    setF((p) => ({ ...p, allDay, reminders: allDay ? defaultAllDayReminders(p.type) : [defaultReminder] }));

  const toggleReminder = (m: number) =>
    set('reminders', f.reminders.includes(m) ? f.reminders.filter((x) => x !== m) : [...f.reminders, m].slice(-5));

  const run = async (fn: () => Promise<void>, what: '저장' | '삭제' = '저장') => {
    setBusy(true);
    setFailed('');
    try {
      await fn();
      onClose();
    } catch (e) {
      setFailed(failText(e, what)); // 창을 닫지 않아 입력한 내용이 남습니다
    } finally {
      setBusy(false);
    }
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const why = problem(f, first);
    setInvalid(why);
    if (!why) run(() => onSave(toInput(f), scope));
    else if (!f.title.trim()) titleRef.current?.focus();
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => {
      // 달력을 짧게 눌러 연 직후에는 같은 터치가 바깥 누름으로 한 번 더 들어올 수 있음
      if (e.target === e.currentTarget && Date.now() - openedAt > 400) leave();
    }}>
      <form className="modal" onSubmit={submit} noValidate>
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
          ref={titleRef}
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

        <div className="row when-row">
          <span className="lbl">{f.type === 'task' ? '날짜' : '시작'}</span>
          <input type="date" aria-label="시작 날짜" value={f.startDate} onChange={(e) => moveStart({ startDate: e.target.value })} />
          {!f.allDay && <input type="time" aria-label="시작 시각" value={f.startTime} onChange={(e) => moveStart({ startTime: e.target.value })} />}
        </div>
        {f.type === 'event' && (
          <div className="row when-row">
            <span className="lbl">종료</span>
            <input type="date" aria-label="종료 날짜" value={f.endDate} min={f.startDate} onChange={(e) => set('endDate', e.target.value)} />
            {!f.allDay && <input type="time" aria-label="종료 시각" value={f.endTime} onChange={(e) => set('endTime', e.target.value)} />}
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
              <option key={r.v} value={r.v}>{r.v === 'none' && repeatUnknown ? '지금 반복 그대로 (규칙을 확인하지 못했어요)' : r.label}</option>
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

        <div className="foot">
          {invalid && problem(f, first) && <p className="save-failed" role="alert">⚠ {problem(f, first)}</p>}
          {needsReconnect && (
            <div className="reconnect" role="alert">
              <span>구글에 다시 연결해야 저장돼요.</span>
              <button type="button" className="primary" disabled={busy} onClick={() => { setFailed(''); onReconnect(); }}>다시 연결</button>
            </div>
          )}
          {failed && !needsReconnect && <p className="save-failed" role="alert">⚠ {failed} 적은 내용은 그대로 있어요.</p>}

          <div className="actions">
            {onDelete && (
              <button
                type="button"
                className="danger"
                disabled={busy}
                onClick={() => {
                  const what = isSeries && scope === 'series' ? '반복 일정 전체를' : '이 항목을';
                  if (confirm(`${what} 삭제할까요?`)) run(() => onDelete(scope), '삭제');
                }}
              >
                삭제
              </button>
            )}
            <span className="spacer" />
            <button type="button" onClick={onClose} disabled={busy}>취소</button>
            <button type="submit" className="primary" disabled={busy}>{busy ? '저장 중…' : '저장'}</button>
          </div>
        </div>
      </form>
    </div>
  );
}
