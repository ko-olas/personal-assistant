import { useState } from 'react';
import type { ItemInput, ItemType } from '../types';
import { newDraft } from '../lib/draft';
import { parseQuick } from '../lib/quickParse';
import { koreanDate, parseLocal, timeStr } from '../lib/date';

interface Props {
  defaultReminder: number;
  onAdd: (draft: ItemInput) => Promise<void>;
  onDetail: (draft: ItemInput) => void;
}

/** 한 줄로 일정·할 일 추가. 해석 결과를 저장 전에 미리 보여 줍니다. */
export default function QuickAdd({ defaultReminder, onAdd, onDetail }: Props) {
  const [text, setText] = useState('');
  const [forced, setForced] = useState<ItemType | null>(null);
  const [busy, setBusy] = useState(false);

  const q = text.trim() ? parseQuick(text) : null;
  const draft = q && newDraft(forced ?? q.type, { ...q, defaultReminder });
  const clear = () => {
    setText('');
    setForced(null);
  };

  return (
    <form
      className="quickadd"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!draft || busy) return;
        setBusy(true);
        try {
          await onAdd(draft);
          clear();
        } catch {
          /* 오류는 상위에서 표시하고, 입력한 내용은 남겨 둡니다 */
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
            <b>{koreanDate(parseLocal(draft.start))}{!draft.allDay && ` ${timeStr(draft.start)}`}</b> {draft.title}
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
        </div>
      )}
    </form>
  );
}
