import { useState } from 'react';
import type { ItemInput, ItemType, Repeat } from '../types';
import { failText } from '../google/errors';
import { newDraft } from '../lib/draft';
import { parseQuick } from '../lib/quickParse';
import { addDays, koreanDateYear, parseLocal, sameDay, timeStr } from '../lib/date';

interface Props {
  defaultReminder: number;
  onAdd: (draft: ItemInput) => Promise<void>;
  onDetail: (draft: ItemInput) => void;
}

const REPEAT_LABEL: Record<Repeat, string> = { none: '', daily: '매일', weekly: '매주', monthly: '매월', yearly: '매년' };

/** 미리보기의 날짜·시간. 끝을 직접 적었을 때만 끝도 보여 줍니다 */
function whenText(d: ItemInput, hasEnd: boolean): string {
  const start = parseLocal(d.start);
  const last = d.allDay ? addDays(parseLocal(d.end), -1) : parseLocal(d.end);
  const endDay = hasEnd && !sameDay(start, last) ? koreanDateYear(last) : '';
  const endTime = hasEnd && !d.allDay ? timeStr(d.end) : '';
  const end = [endDay, endTime].filter(Boolean).join(' ');
  return `${koreanDateYear(start)}${d.allDay ? '' : ` ${timeStr(d.start)}`}${end ? ` ~ ${end}` : ''}`;
}

/** 한 줄로 일정·할 일 추가. 해석 결과를 저장 전에 미리 보여 줍니다. */
export default function QuickAdd({ defaultReminder, onAdd, onDetail }: Props) {
  const [text, setText] = useState('');
  const [forced, setForced] = useState<ItemType | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState('');

  const q = text.trim() ? parseQuick(text) : null;
  const type = forced ?? q?.type ?? 'task';
  // 할 일은 하루짜리라 며칠짜리 기간의 끝은 쓰지 않습니다
  const end = type === 'task' && q?.end && !sameDay(q.start, q.end) ? undefined : q?.end;
  const draft: ItemInput | null = q && { ...newDraft(type, { ...q, end, defaultReminder }), repeat: q.repeat };
  const clear = () => {
    setText('');
    setForced(null);
    setFailed('');
  };

  return (
    <form
      className="quickadd"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!draft || busy) return;
        setBusy(true);
        setFailed('');
        try {
          await onAdd(draft);
          clear();
        } catch (e) {
          setFailed(failText(e)); // 입력한 내용은 남겨 둡니다
        } finally {
          setBusy(false);
        }
      }}
    >
      <div className="quickadd-line">
        <input
          aria-label="빠른 추가"
          placeholder="빠른 추가 — 예: 내일 3시 치과 / 금요일 관리비 납부"
          value={text}
          onChange={(e) => setText(e.target.value)}
          enterKeyHint="done"
        />
        <button className="primary" disabled={!draft || busy}>추가</button>
      </div>
      {draft && (
        <div className="quickadd-preview">
          <button
            type="button"
            className="chip on"
            title="눌러서 일정/할 일 바꾸기"
            onClick={() => setForced(draft.type === 'event' ? 'task' : 'event')}
          >
            {draft.type === 'event' ? '📅 일정' : '✅ 할 일'} ⇄
          </button>
          <span>
            <b>{whenText(draft, !!end)}</b>
            {draft.repeat !== 'none' && <b> · {REPEAT_LABEL[draft.repeat]} 반복</b>} {draft.title}
          </span>
          <button
            type="button"
            className="link detail"
            onClick={() => {
              onDetail(draft);
              clear();
            }}
          >
            자세히 입력
          </button>
          {q?.warnings.map((w) => <p key={w} className="quickadd-warn" role="status">⚠ {w}</p>)}
        </div>
      )}
      {failed && draft && <p className="save-failed" role="alert">⚠ {failed} 적은 내용은 그대로 있어요.</p>}
    </form>
  );
}
