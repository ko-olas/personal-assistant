import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  addMonths, newId, LedgerStore, type Entry, type Fixed, type LedgerData,
} from '../ledger/ledger';
import { classify, EXPENSE_CATEGORIES, INCOME_CATEGORIES, isIncome, normalize, parseAmount, splitLine } from '../ledger/classify';
import { GoogleSheetTables, LocalTables } from '../ledger/tables';
import { koreanDate, parseLocal, toDateStr } from '../lib/date';
import { APP_GOOGLE_NOTICE, isApp, useBackToClose } from '../lib/platform';

interface Props {
  google: boolean;
  /** 구글 모드일 때 가계부 권한이 있는지 */
  ready: boolean;
  /** 다시 연결 등으로 새로 읽어야 할 때 바뀌는 값 */
  rev: number;
  onGrant: () => void;
  onToast: (msg: string) => void;
  onError: (e: unknown) => void;
}

const won = (n: number) => `${n.toLocaleString('ko-KR')}원`;
const todayStr = () => toDateStr(new Date());

function CategorySelect({ value, onChange }: { value: string; onChange: (c: string) => void }) {
  const known = [...EXPENSE_CATEGORIES, ...INCOME_CATEGORIES].includes(value);
  return (
    <select aria-label="분류" value={value} onChange={(e) => onChange(e.target.value)}>
      {!known && <option>{value}</option>}
      <optgroup label="지출">{EXPENSE_CATEGORIES.map((c) => <option key={c}>{c}</option>)}</optgroup>
      <optgroup label="수입">{INCOME_CATEGORIES.map((c) => <option key={c}>{c}</option>)}</optgroup>
    </select>
  );
}

export default function LedgerView({ google, ready, rev, onGrant, onToast, onError }: Props) {
  const tables = useMemo(() => (google ? new GoogleSheetTables() : new LocalTables()), [google]);
  const store = useMemo(() => new LedgerStore(tables), [tables]);
  const [data, setData] = useState<LedgerData | null>(null);
  const [failed, setFailed] = useState(false);
  const [sheetUrl, setSheetUrl] = useState('');
  const [changed, setChanged] = useState<string[]>([]);
  const [month, setMonth] = useState(() => todayStr().slice(0, 7));
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<Entry | null>(null);
  const [filter, setFilter] = useState<string | null>(null);

  // 입력 줄
  const itemRef = useRef<HTMLInputElement>(null);
  const [item, setItem] = useState('');
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(todayStr);
  const [picked, setPicked] = useState<string | null>(null);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      setData(await store.load());
      if (tables instanceof GoogleSheetTables) {
        setSheetUrl(await tables.url());
        setChanged(tables.changedTables);
      }
    } catch (e) {
      setFailed(true);
      onError(e);
    }
  }, [store, tables, onError]);

  useEffect(() => {
    if (ready) load();
  }, [ready, rev, load]);

  // 시트나 다른 기기에서 고치고 이 화면으로 돌아오면 다시 읽기
  useEffect(() => {
    if (!ready) return;
    let last = Date.now();
    const refresh = () => {
      if (document.visibilityState !== 'visible' || Date.now() - last < 3_000) return;
      last = Date.now();
      load();
    };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [ready, load]);

  /** 저장 후 다시 읽기. 성공 여부를 돌려줌 */
  const act = async (fn: () => Promise<unknown>, ok?: string): Promise<boolean> => {
    setBusy(true);
    try {
      await fn();
      if (ok) onToast(ok);
      await load();
      return true;
    } catch (e) {
      onError(e);
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (!ready) {
    return (
      <div className="ledger">
        <section className="card ledger-gate">
          <h2>가계부를 구글 시트에 저장합니다</h2>
          <p className="help">
            내 구글 드라이브에 「개인 비서 가계부」 시트를 만들어 PC와 폰에서 함께 씁니다.
            이 앱은 자기가 만든 파일만 볼 수 있고, 드라이브의 다른 파일은 볼 수 없습니다.
          </p>
          <button className="primary" onClick={onGrant}>구글 연결하고 시작하기</button>
        </section>
      </div>
    );
  }
  if (!data) {
    return (
      <div className="ledger">
        <section className="card ledger-gate">
          {failed ? (
            <>
              <p>가계부를 불러오지 못했습니다.</p>
              <button onClick={load}>다시 시도</button>
            </>
          ) : <p className="empty">가계부를 불러오는 중…</p>}
        </section>
      </div>
    );
  }

  // ---- 자동 분류 미리보기 ----
  const line = amount.trim() ? null : splitLine(item);
  const name = line?.item ?? item.trim();
  const value = line?.amount ?? parseAmount(amount);
  const auto = classify(name, data.rules);
  const category = picked ?? auto;

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name || !value || busy) return;
    const taught = category !== auto;
    const ok = await act(async () => {
      if (taught) await store.learn(name, category);
      await store.saveEntry({ id: newId(), date, item: name, amount: value, category, memo: '' });
    }, `${name} ${won(value)} → ${category}${taught ? ' (다음부터 이 분류로 기억할게요)' : ''}`);
    if (ok) {
      setItem('');
      setAmount('');
      setPicked(null);
      setMonth(date.slice(0, 7));
      itemRef.current?.focus(); // 이어서 바로 입력
    }
  };

  // ---- 이번 달 집계 ----
  const inMonth = data.entries.filter((e) => e.date.startsWith(month));
  const spent = inMonth.filter((e) => !isIncome(e.category));
  const sum = (l: Entry[]) => l.reduce((s, e) => s + e.amount, 0);
  const totalOut = sum(spent);
  const totalIn = sum(inMonth.filter((e) => isIncome(e.category)));
  const byCat = Object.entries(
    spent.reduce<Record<string, number>>((m, e) => ({ ...m, [e.category]: (m[e.category] ?? 0) + e.amount }), {}),
  ).sort((a, b) => b[1] - a[1]);
  const active = byCat.some(([c]) => c === filter) ? filter : null;
  const listed = inMonth.filter((e) => !active || e.category === active).reverse().sort((a, b) => b.date.localeCompare(a.date));
  const days = [...new Set(listed.map((e) => e.date))];
  const latest = data.entries.reduce((m, e) => (e.date > m ? e.date : m), '').slice(0, 7);
  const left = data.budget - totalOut;
  const usedPct = data.budget ? Math.round((totalOut / data.budget) * 100) : 0;

  const editBudget = () => {
    const input = prompt('한 달 예산은 얼마인가요? (예: 100만, 0이면 예산 끄기)', data.budget ? String(data.budget) : '');
    if (input === null) return;
    const n = input.trim() === '0' ? 0 : parseAmount(input);
    if (n === null) onError(new Error('금액을 알아보지 못했어요. 예: 100만, 1500000'));
    else act(() => store.setBudget(n), n ? `한 달 예산: ${won(n)}` : '예산을 껐습니다');
  };

  return (
    <div className="ledger">
      {!google && isApp() && (
        <p className="card warn ledger-local">
          <span>⚠ 가계부가 <b>이 폰에만</b> 저장되고 구글 시트 내용은 보이지 않아요. {APP_GOOGLE_NOTICE}</span>
        </p>
      )}
      {!google && !isApp() && (
        <p className="card warn ledger-local">
          <span>⚠ 이 브라우저는 구글에 연결되지 않아, 가계부가 <b>이 브라우저에만</b> 저장되고 구글 시트 내용은 보이지 않아요.</span>
          <button className="primary" onClick={onGrant}>구글 연결</button>
        </p>
      )}
      <form className="card ledger-add" onSubmit={add}>
        <input
          ref={itemRef}
          className="grow"
          aria-label="항목"
          placeholder="항목 (예: 스타벅스)"
          value={item}
          onChange={(e) => {
            setItem(e.target.value);
            setPicked(null);
          }}
        />
        <input
          className="amount"
          aria-label="얼마"
          placeholder="얼마 (예: 4500)"
          inputMode="numeric"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />
        <input type="date" aria-label="날짜" value={date} required onChange={(e) => setDate(e.target.value)} />
        <button className="primary" disabled={!name || !value || busy}>{busy ? '저장 중…' : '추가'}</button>
        {name && (
          <div className="ledger-preview">
            <span>자동 분류</span>
            <CategorySelect value={category} onChange={setPicked} />
            {value ? <b>{isIncome(category) ? '+' : '−'}{won(value)}</b> : <span className="empty">금액을 입력하세요</span>}
          </div>
        )}
      </form>

      <div className="ledger-month">
        <button aria-label="이전 달" onClick={() => setMonth(addMonths(month, -1))}>‹</button>
        <h2>{Number(month.slice(0, 4))}년 {Number(month.slice(5))}월</h2>
        <button aria-label="다음 달" onClick={() => setMonth(addMonths(month, 1))}>›</button>
        <span className="ledger-tools">
          <button disabled={busy} onClick={() => act(async () => undefined)}>↻ 새로고침</button>
          {sheetUrl && <a href={sheetUrl} target="_blank" rel="noreferrer">구글 시트 ↗</a>}
        </span>
      </div>

      <p className="ledger-status">
        {google ? '구글 시트' : isApp() ? '이 폰' : '이 브라우저'}에서 총 {data.entries.length}건 읽음 · 이 달 {inMonth.length}건
        {inMonth.length === 0 && latest && latest !== month && (
          <button className="link" onClick={() => setMonth(latest)}>
            가장 최근 내역은 {Number(latest.slice(0, 4))}년 {Number(latest.slice(5))}월에 있어요 →
          </button>
        )}
      </p>
      {changed.length > 0 && (
        <p className="card warn ledger-skipped">
          ⚠ 구글 시트 「{changed.join('」, 「')}」의 맨 윗줄(제목)이나 열 순서가 바뀌어 제대로 읽지 못할 수 있어요.
          시트에서 Ctrl+Z로 되돌려 주세요.
        </p>
      )}

      {data.skipped.length > 0 && (
        <p className="card warn ledger-skipped">
          ⚠ 시트에 있는 {data.skipped.slice(0, 3).join(', ')}{data.skipped.length > 3 && ` 외 ${data.skipped.length - 3}건`}은(는)
          날짜나 금액이 비어 있어 여기에 나오지 않아요. 시트에서 채운 뒤 새로고침을 눌러 주세요.
        </p>
      )}

      <div className="stats">
        <section className="card stat"><span>쓴 돈</span><b>{won(totalOut)}</b></section>
        <section className="card stat"><span>들어온 돈</span><b>{won(totalIn)}</b></section>
        <section className="card stat budget">
          <span>
            {data.budget ? (left >= 0 ? '남은 예산' : '⚠ 예산 초과') : '한 달 예산'}
            <button className="link" onClick={editBudget}>{data.budget ? '변경' : '정하기'}</button>
          </span>
          {data.budget ? (
            <>
              <b className={left < 0 ? 'over' : ''}>{won(Math.abs(left))}</b>
              <div
                className={`meter ${left < 0 ? 'over' : ''}`}
                role="meter"
                aria-label="예산 사용률"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.min(100, usedPct)}
              >
                <i style={{ width: `${Math.min(100, usedPct)}%` }} />
              </div>
              <small>{won(data.budget)} 중 {usedPct}% 사용</small>
            </>
          ) : <small>정해 두면 남은 금액을 보여 드려요</small>}
        </section>
      </div>

      <div className="ledger-cols">
        <div className="ledger-side">
          <section className="card">
            <h2>어디에 썼나</h2>
            {byCat.length === 0 && <p className="empty">이 달에는 지출이 없어요.</p>}
            <div className="bars">
              {byCat.map(([c, v]) => (
                <button
                  key={c}
                  className={`bar ${active && active !== c ? 'dim' : ''}`}
                  aria-pressed={active === c}
                  title={`${c} ${won(v)} · 지출의 ${Math.round((v / totalOut) * 100)}% · ${spent.filter((e) => e.category === c).length}건`}
                  onClick={() => setFilter(active === c ? null : c)}
                >
                  <span className="bar-name">{c}</span>
                  <span className="bar-track"><i style={{ width: `${(v / byCat[0][1]) * 100}%` }} /></span>
                  <span className="bar-val">{won(v)}<small>{Math.round((v / totalOut) * 100)}%</small></span>
                </button>
              ))}
            </div>
          </section>
          <FixedCard
            data={data}
            busy={busy}
            onSave={(f) => act(() => store.saveFixed(f), `고정 지출 저장: 매월 ${f.day}일 ${f.item}`)}
            onRemove={(f) => {
              if (confirm(`고정 지출 '${f.item}'의 자동 등록을 그만할까요? 이미 등록된 내역은 남습니다.`)) {
                act(() => store.removeFixed(f.id), '자동 등록을 껐습니다');
              }
            }}
          />
        </div>

        <section className="card ledger-list">
          <h2>
            내역 {active && <button className="chip on" onClick={() => setFilter(null)}>{active} ✕</button>}
          </h2>
          {days.length === 0 && <p className="empty">위 칸에 항목과 금액만 적으면 분류는 알아서 해 드려요.</p>}
          {days.map((d) => (
            <div key={d}>
              <h3>{koreanDate(parseLocal(d))}</h3>
              <ul>
                {listed.filter((e) => e.date === d).map((e) => (
                  <li key={e.id}>
                    <button className="entry" onClick={() => setEditing(e)}>
                      <span className="entry-name">{e.item}<small>{[e.category, e.memo].filter(Boolean).join(' · ')}</small></span>
                      <b className={isIncome(e.category) ? 'income' : ''}>{isIncome(e.category) ? '+' : ''}{won(e.amount)}</b>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </section>
      </div>

      {editing && (
        <EntryDialog
          entry={editing}
          busy={busy}
          onClose={() => setEditing(null)}
          onSave={async (next) => {
            const taught = next.category !== editing.category && data.rules[normalize(next.item)] !== next.category;
            const ok = await act(async () => {
              if (taught) await store.learn(next.item, next.category);
              await store.saveEntry(next);
            }, taught ? `'${next.item}'은(는) 다음부터 ${next.category}(으)로 분류할게요` : '저장했습니다');
            if (ok) setEditing(null);
          }}
          onDelete={async () => {
            if (confirm(`'${editing.item}' 내역을 삭제할까요?`) && (await act(() => store.removeEntry(editing.id), '삭제했습니다'))) {
              setEditing(null);
            }
          }}
        />
      )}
    </div>
  );
}

function EntryDialog({ entry, busy, onSave, onDelete, onClose }: {
  entry: Entry;
  busy: boolean;
  onSave: (e: Entry) => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  const [e, setE] = useState(entry);
  const [amount, setAmount] = useState(String(entry.amount));
  const n = parseAmount(amount);
  useBackToClose(() => !busy && onClose());
  return (
    <div className="modal-backdrop" onMouseDown={(ev) => ev.target === ev.currentTarget && onClose()}>
      <form
        className="modal"
        onSubmit={(ev) => {
          ev.preventDefault();
          if (n && e.item.trim()) onSave({ ...e, item: e.item.trim(), amount: n });
        }}
      >
        <h2>내역 수정</h2>
        <label className="field">항목<input value={e.item} onChange={(x) => setE({ ...e, item: x.target.value })} /></label>
        <label className="field">금액<input inputMode="numeric" value={amount} onChange={(x) => setAmount(x.target.value)} /></label>
        <label className="field">분류<CategorySelect value={e.category} onChange={(category) => setE({ ...e, category })} /></label>
        <label className="field">날짜<input type="date" required value={e.date} onChange={(x) => setE({ ...e, date: x.target.value })} /></label>
        <label className="field">메모<input value={e.memo} onChange={(x) => setE({ ...e, memo: x.target.value })} /></label>
        <div className="actions">
          <button type="button" className="danger" disabled={busy} onClick={onDelete}>삭제</button>
          <span className="spacer" />
          <button type="button" onClick={onClose}>취소</button>
          <button className="primary" disabled={busy || !n || !e.item.trim()}>저장</button>
        </div>
      </form>
    </div>
  );
}

function FixedCard({ data, busy, onSave, onRemove }: {
  data: LedgerData;
  busy: boolean;
  onSave: (f: Fixed) => Promise<boolean>;
  onRemove: (f: Fixed) => void;
}) {
  const [open, setOpen] = useState(false);
  const [item, setItem] = useState('');
  const [amount, setAmount] = useState('');
  const [day, setDay] = useState('');
  const [thisMonth, setThisMonth] = useState(true);
  const n = parseAmount(amount);
  const d = Number(day);
  const valid = !!item.trim() && !!n && d >= 1 && d <= 31;

  return (
    <section className="card fixed-card">
      <h2>매달 자동 등록 <button className="link" onClick={() => setOpen(!open)}>{open ? '닫기' : '+ 추가'}</button></h2>
      {data.fixed.length === 0 && !open && <p className="empty">월세·구독료를 넣어 두면 날짜에 맞춰 내역에 자동으로 들어가요.</p>}
      <ul>
        {[...data.fixed].sort((a, b) => a.day - b.day).map((f) => (
          <li key={f.id} className="fixed-row">
            <span className="entry-name">{f.item}<small>매월 {f.day}일 · {f.category}</small></span>
            <b>{won(f.amount)}</b>
            <button className="link" aria-label={`${f.item} 자동 등록 삭제`} disabled={busy} onClick={() => onRemove(f)}>✕</button>
          </li>
        ))}
      </ul>
      {open && (
        <form
          className="fixed-form"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!valid || !n) return;
            const now = todayStr().slice(0, 7);
            const ok = await onSave({
              id: newId(), item: item.trim(), amount: n, day: d,
              category: classify(item, data.rules),
              lastMonth: thisMonth ? addMonths(now, -1) : now,
            });
            if (ok) {
              setItem('');
              setAmount('');
              setDay('');
              setOpen(false);
            }
          }}
        >
          <input aria-label="고정 항목" placeholder="항목 (예: 월세)" value={item} onChange={(e) => setItem(e.target.value)} />
          <input aria-label="고정 금액" placeholder="얼마" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value)} />
          <label>매월 <input aria-label="매월 며칠" type="number" min={1} max={31} value={day} onChange={(e) => setDay(e.target.value)} /> 일</label>
          <label className="row check"><input type="checkbox" checked={thisMonth} onChange={(e) => setThisMonth(e.target.checked)} /> 이번 달부터 등록</label>
          <button className="primary" disabled={!valid || busy}>저장</button>
        </form>
      )}
    </section>
  );
}
