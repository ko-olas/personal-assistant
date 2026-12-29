import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  addMonths, hasFixedEntry, isIncomeEntry, newId, LedgerStore, type Entry, type Fixed, type LedgerData,
} from '../ledger/ledger';
import { classify, EXPENSE_CATEGORIES, INCOME_CATEGORIES, isIncome, normalize, parseAmount, splitLine } from '../ledger/classify';
import { GoogleSheetTables, LocalTables } from '../ledger/tables';
import { AccountError, AuthError, DeletedError, failText, LedgerGoneError, LedgerMissingError, LedgerScopeError } from '../google/errors';
import { koreanDate, parseLocal, toDateStr } from '../lib/date';
import { isApp, useBackToClose } from '../lib/platform';

/** 입력 줄에 적던 내용. 다른 탭에 다녀와도 남도록 App이 보관합니다 */
export interface LedgerDraft {
  item: string;
  amount: string;
  /** 직접 고른 날짜. null이면 항상 오늘 */
  date: string | null;
  picked: string | null;
  /** 저장하는 중 */
  saving: boolean;
  /** 저장에 실패한 내용과 그 id. 같은 내용을 다시 저장하면 같은 id를 씁니다 */
  retry: { key: string; id: string } | null;
}
export const emptyDraft: LedgerDraft = { item: '', amount: '', date: null, picked: null, saving: false, retry: null };

interface Props {
  draft: LedgerDraft;
  onDraft: (update: (d: LedgerDraft) => LedgerDraft) => void;
  /** 다른 탭으로 간 뒤 저장이 끝남 */
  onSavedAway: () => void;
  google: boolean;
  /** 구글 모드일 때 가계부 권한이 있는지 */
  ready: boolean;
  /** 앱에서 구글에 새로 연결할 때마다 바뀌는 값 */
  session: number;
  /** 다시 연결 등으로 새로 읽어야 할 때 바뀌는 값 */
  rev: number;
  onGrant: () => void;
  /** 앱: 구글 계정 선택 화면을 띄워 다시 연결 */
  onOtherAccount: () => void;
  /** 앱: 저장된 캘린더가 지금 계정의 것인지 확인. 아니면 AccountError */
  onCheckAccount: () => Promise<void>;
  /** 앱: 구글에 연결하는 중이라 버튼을 잠금 */
  locked: boolean;
  onToast: (msg: string) => void;
  onError: (e: unknown) => void;
}

/**
 * 저장에 실패한 뒤 같은 내용을 다시 저장하면 같은 id를 돌려줍니다.
 * 응답만 못 받았고 실제로는 저장된 경우에도 두 번 들어가지 않습니다.
 */
function useRetryId() {
  const last = useRef({ key: '', id: '' });
  return {
    idFor(...content: unknown[]) {
      const key = JSON.stringify(content);
      if (last.current.key !== key) last.current = { key, id: newId() };
      return last.current.id;
    },
    done() {
      last.current = { key: '', id: '' };
    },
  };
}

type Gate = 'missing' | 'scope' | 'account' | 'gone';

/** 가계부를 읽고 쓰지 말고 안내 화면을 보여야 하는 오류 */
function gateOf(e: unknown): Gate | null {
  if (e instanceof LedgerMissingError) return 'missing';
  if (e instanceof LedgerScopeError) return 'scope';
  if (e instanceof AccountError) return 'account';
  if (e instanceof LedgerGoneError) return 'gone';
  return null;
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

export default function LedgerView({ draft, onDraft, onSavedAway, google, ready, session, rev, onGrant, onOtherAccount, onCheckAccount, locked, onToast, onError }: Props) {
  const tables = useMemo(() => (google ? new GoogleSheetTables() : new LocalTables()), [google, session]); // eslint-disable-line react-hooks/exhaustive-deps
  const store = useMemo(() => new LedgerStore(tables), [tables]);
  const [data, setData] = useState<LedgerData | null>(null);
  const [failed, setFailed] = useState(false);
  const [gate, setGate] = useState<Gate | null>(null); // 앱에서만
  const [saveError, setSaveError] = useState('');
  const [sheetUrl, setSheetUrl] = useState('');
  const [changed, setChanged] = useState<string[]>([]);
  const [today, setToday] = useState(todayStr);
  /** 직접 고른 달. null이면 항상 이번 달 */
  const [pickedMonth, setPickedMonth] = useState<string | null>(null);
  const month = pickedMonth ?? today.slice(0, 7);
  const setMonth = (m: string) => setPickedMonth(m === todayStr().slice(0, 7) ? null : m);
  const [working, setBusy] = useState(false);
  const busy = working || draft.saving;
  const [editing, setEditing] = useState<Entry | null>(null);
  const [filter, setFilter] = useState<string | null>(null);

  // 입력 줄
  const itemRef = useRef<HTMLInputElement>(null);
  const { item, amount, picked } = draft;
  const date = draft.date ?? today;
  const change = (part: Partial<LedgerDraft>) => onDraft((d) => ({ ...d, ...part }));

  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // 자정이 지나거나 다음 날 돌아오면 날짜 칸과 달을 오늘로 (직접 고른 것은 그대로)
  useEffect(() => {
    const tick = () => setToday(todayStr());
    const t = setInterval(tick, 30_000);
    window.addEventListener('focus', tick);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(t);
      window.removeEventListener('focus', tick);
      document.removeEventListener('visibilitychange', tick);
    };
  }, []);

  const activeStore = useRef(store);
  useEffect(() => {
    activeStore.current = store;
  });

  const load = useCallback(async () => {
    setFailed(false);
    try {
      const next = await store.load();
      if (activeStore.current !== store) return; // 그 사이 다른 저장소로 바뀜
      setData(next);
      setGate(null);
      if (tables instanceof GoogleSheetTables) {
        setSheetUrl(await tables.url());
        setChanged(tables.changedTables);
      }
    } catch (e) {
      if (activeStore.current !== store) return;
      const g = gateOf(e);
      if (g) setGate(g);
      else {
        setFailed(true);
        onError(e);
      }
    }
  }, [store, tables, onError]);

  useEffect(() => {
    if (ready) load();
  }, [ready, rev, load, today]);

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
  const act = async (fn: () => Promise<unknown>, ok?: string, what: '저장' | '삭제' = '저장'): Promise<boolean> => {
    setBusy(true);
    setSaveError('');
    try {
      await fn();
      if (ok) onToast(ok);
      await load();
      return true;
    } catch (e) {
      setSaveError(failText(e, what));
      const g = gateOf(e);
      if (g) setGate(g); // 더 저장하지 않고 안내 화면으로
      if (e instanceof AuthError) onError(e); // '다시 연결' 배너
      if (g || !editing || !mounted.current) onError(new Error(failText(e, what))); // 수정 창은 창 안에 보여 줍니다
      if (e instanceof DeletedError) load(); // 지워진 내역을 화면에서도 없앰
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (google && ready && gate) {
    /** 사용자가 눌렀을 때만, 일정과 같은 계정인지 확인한 뒤 찾거나 만듭니다 */
    const open = async (create: boolean) => {
      if (!(tables instanceof GoogleSheetTables) || busy) return;
      if (create && !confirm('새 가계부를 만들까요? 웹에서 이미 가계부를 쓰고 있다면 만들지 마세요. 가계부가 두 개로 나뉘어요.')) return;
      setBusy(true);
      try {
        await onCheckAccount();
        await (create ? tables.create() : tables.search());
        await load();
      } catch (e) {
        const g = gateOf(e);
        if (g) setGate(g);
        if (!(e instanceof LedgerMissingError)) onError(e);
        else onToast('이 구글 계정에서 가계부를 찾지 못했어요');
      } finally {
        setBusy(false);
      }
    };
    const wait = busy || locked;
    return (
      <div className="ledger">
        <section className="card ledger-gate">
          {gate === 'scope' ? (
            <>
              <h2>가계부를 쓰려면 권한이 하나 더 필요해요</h2>
              <p className="help">
                일정은 그대로 쓸 수 있어요. 가계부는 구글 드라이브에 저장하므로 드라이브 권한을 허용해 주세요.
                이 앱은 자기가 만든 파일만 볼 수 있고, 드라이브의 다른 파일은 볼 수 없습니다.
              </p>
              <button className="primary" disabled={wait} onClick={onGrant}>드라이브 권한 허용하기</button>
            </>
          ) : (
            <>
              {gate === 'missing' && (
                <>
                  <h2>기존 가계부를 찾지 못했어요</h2>
                  <p className="help">
                    웹에서 가계부를 쓰고 있었다면 <b>다른 구글 계정</b>으로 연결했거나, 시트가 휴지통에 있을 수 있어요.
                    그때는 새로 만들지 말고 먼저 확인해 주세요. 아직 아무것도 만들지 않았어요.
                  </p>
                </>
              )}
              {gate === 'account' && (
                <>
                  <h2>다른 구글 계정으로 연결된 것 같아요</h2>
                  <p className="help">
                    쓰던 가계부가 지금 계정에서 보이지 않아 읽기와 저장을 멈췄어요. 계정을 다시 골라 주세요.
                    가계부 시트를 완전히 지웠다면 '다시 찾기'를 눌러 주세요.
                  </p>
                </>
              )}
              {gate === 'gone' && (
                <>
                  <h2>쓰던 가계부가 휴지통에 있거나 합쳐졌어요</h2>
                  <p className="help">
                    엉뚱한 곳에 적지 않도록 읽기와 저장을 멈췄어요. 휴지통에 있다면 구글 드라이브에서 복원해 주세요.
                    다른 가계부로 합쳐졌다면 '다시 찾기'를 눌러 주세요.
                  </p>
                </>
              )}
              <div className="gate-actions">
                <button className={gate === 'account' ? '' : 'primary'} disabled={wait} onClick={() => open(false)}>다시 찾기</button>
                <button className={gate === 'account' ? 'primary' : ''} disabled={wait} onClick={onOtherAccount}>다른 계정 고르기</button>
                {gate === 'missing' && <button disabled={wait} onClick={() => open(true)}>처음 써요, 새로 만들기</button>}
              </div>
            </>
          )}
        </section>
      </div>
    );
  }
  // 앱에서는 이미 불러온 뒤라면 '다시 연결'이 필요해도 화면을 유지해, 적던 내용을 남깁니다
  if (!ready && !(data && (isApp() || editing))) { // 수정하던 창이 있으면 화면을 바꾸지 않고 창 안에서 다시 연결합니다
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
    const key = JSON.stringify([date, name, value, category]);
    const id = draft.retry?.key === key ? draft.retry.id : newId();
    change({ saving: true, retry: { key, id } });
    const ok = await act(async () => {
      if (taught) await store.learn(name, category);
      await store.saveEntry({ id, date, item: name, amount: value, category, memo: '' });
    }, `${name} ${won(value)} → ${category}${taught ? ' (다음부터 이 분류로 기억할게요)' : ''}`);
    if (!ok) change({ saving: false, date }); // 자정을 넘겨 다시 저장해도 같은 내역이 되도록 날짜를 고정
    else {
      onDraft(() => ({ ...emptyDraft, date: draft.date === todayStr() ? null : draft.date }));
      if (!mounted.current) return onSavedAway();
      setMonth(date.slice(0, 7));
      itemRef.current?.focus(); // 이어서 바로 입력
    }
  };

  // ---- 이번 달 집계 ----
  const inMonth = data.entries.filter((e) => e.date.startsWith(month));
  const spent = inMonth.filter((e) => !isIncomeEntry(e));
  const sum = (l: Entry[]) => l.reduce((s, e) => s + e.amount, 0);
  const totalOut = sum(spent);
  const totalIn = sum(inMonth.filter(isIncomeEntry));
  const byCat = Object.entries(
    spent.reduce<Record<string, number>>((m, e) => ({ ...m, [e.category]: (m[e.category] ?? 0) + e.amount }), {}),
  ).sort((a, b) => b[1] - a[1]);
  const active = byCat.some(([c]) => c === filter) ? filter : null;
  const listed = inMonth.filter((e) => !active || (e.category === active && !isIncomeEntry(e))).reverse().sort((a, b) => b.date.localeCompare(a.date));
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
      {!google && (
        <p className="card warn ledger-local">
          {isApp()
            ? <span>⚠ 구글에 연결되지 않아, 가계부가 <b>이 폰에만</b> 저장되고 구글 시트 내용은 보이지 않아요.</span>
            : <span>⚠ 이 브라우저는 구글에 연결되지 않아, 가계부가 <b>이 브라우저에만</b> 저장되고 구글 시트 내용은 보이지 않아요.</span>}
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
            change({ item: e.target.value, picked: null });
          }}
        />
        <input
          className="amount"
          aria-label="얼마"
          placeholder="얼마 (예: 4500)"
          inputMode="numeric"
          value={amount}
          onChange={(e) => change({ amount: e.target.value })}
        />
        <input
          type="date"
          aria-label="날짜"
          value={date}
          required
          onChange={(e) => change({ date: e.target.value === todayStr() ? null : e.target.value })}
        />
        <button className="primary" disabled={!name || !value || busy}>{busy ? '저장 중…' : '추가'}</button>
        {name && (
          <div className="ledger-preview">
            <span>자동 분류</span>
            <CategorySelect value={category} onChange={(c) => change({ picked: c })} />
            {value ? <b>{isIncome(category) ? '+' : '−'}{won(value)}</b> : <span className="empty">금액을 입력하세요</span>}
          </div>
        )}
        {saveError && !editing && <p className="save-failed" role="alert">⚠ {saveError} 적은 내용은 그대로 있어요.</p>}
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
          날짜나 금액이 비어 있거나 알아볼 수 없어 합계에 넣지 못했어요. 시트에서 금액을 4000처럼 0보다 큰 숫자로 고친 뒤 새로고침을 눌러 주세요.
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
            onEdit={(before, after) => act(
              () => store.editFixed(before, after),
              data.entries.some((e) => e.id === `fix-${before.id}-${todayStr().slice(0, 7)}`)
                ? '고정 지출을 고쳤어요. 이미 등록된 이번 달 내역은 그대로이니, 필요하면 내역에서 따로 고쳐 주세요'
                : `고정 지출을 고쳤어요: 매월 ${after.day}일 ${after.item} ${won(after.amount)}`,
            )}
            onRemove={(f) => {
              if (confirm(`고정 지출 '${f.item}'의 자동 등록을 그만할까요? 이미 등록된 내역은 남습니다.`)) {
                act(() => store.removeFixed(f.id), '자동 등록을 껐습니다', '삭제');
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
                    <button className="entry" onClick={() => {
                      setSaveError('');
                      setEditing(e);
                    }}>
                      <span className="entry-name">{e.item}<small>{[e.category, e.memo].filter(Boolean).join(' · ')}</small></span>
                      <b className={isIncomeEntry(e) ? 'income' : ''}>{isIncomeEntry(e) ? '+' : ''}{won(e.amount)}</b>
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
          error={saveError}
          needsReconnect={google && !ready}
          onReconnect={() => {
            setSaveError('');
            onGrant();
          }}
          onClose={() => {
            setSaveError('');
            setEditing(null);
          }}
          onSave={async (next) => {
            const taught = next.category !== editing.category && data.rules[normalize(next.item)] !== next.category;
            const ok = await act(async () => {
              await store.editEntry(editing, next);
              if (taught) await store.learn(next.item, next.category);
            }, taught ? `'${next.item}'은(는) 다음부터 ${next.category}(으)로 분류할게요` : '저장했습니다');
            if (ok) setEditing(null);
          }}
          onDelete={async () => {
            if (confirm(`'${editing.item}' 내역을 삭제할까요?`) && (await act(() => store.removeEntry(editing.id), '삭제했습니다', '삭제'))) {
              setEditing(null);
            }
          }}
        />
      )}
    </div>
  );
}

function EntryDialog({ entry, busy, error, needsReconnect, onReconnect, onSave, onDelete, onClose }: {
  entry: Entry;
  busy: boolean;
  error: string;
  needsReconnect: boolean;
  onReconnect: () => void;
  onSave: (e: Entry) => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  const [e, setE] = useState(entry);
  const [amount, setAmount] = useState(String(entry.amount));
  const n = parseAmount(amount);
  /** 바뀐 내용이 있을 때만 묻고 닫습니다 */
  const leave = () => {
    if (busy) return;
    const dirty = JSON.stringify(e) !== JSON.stringify(entry) || amount !== String(entry.amount);
    if (!dirty || confirm('적은 내용을 버릴까요?')) onClose();
  };
  useBackToClose(leave);
  return (
    <div className="modal-backdrop" onMouseDown={(ev) => ev.target === ev.currentTarget && leave()}>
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
        {needsReconnect && (
          <div className="reconnect" role="alert">
            <span>구글에 다시 연결해야 저장돼요. 적은 내용은 그대로 있어요.</span>
            <button type="button" className="primary" disabled={busy} onClick={onReconnect}>다시 연결</button>
          </div>
        )}
        {error && !needsReconnect && <p className="save-failed" role="alert">⚠ {error} 적은 내용은 그대로 있어요.</p>}
        <div className="actions">
          <button type="button" className="danger" disabled={busy} onClick={onDelete}>삭제</button>
          <span className="spacer" />
          <button type="button" disabled={busy} onClick={onClose}>취소</button>
          <button className="primary" disabled={busy || !n || !e.item.trim()}>저장</button>
        </div>
      </form>
    </div>
  );
}

function FixedCard({ data, busy, onSave, onEdit, onRemove }: {
  data: LedgerData;
  busy: boolean;
  onSave: (f: Fixed) => Promise<boolean>;
  onEdit: (before: Fixed, after: Fixed) => Promise<boolean>;
  onRemove: (f: Fixed) => void;
}) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<Fixed | null>(null);
  const [item, setItem] = useState('');
  const [amount, setAmount] = useState('');
  const [day, setDay] = useState('');
  /** '이번 달부터 등록'을 직접 고른 값 */
  const [fromNow, setFromNow] = useState<boolean | null>(null);
  const retryId = useRetryId();
  const n = parseAmount(amount);
  const d = Number(day);
  const valid = !!item.trim() && !!n && Number.isInteger(d) && d >= 1 && d <= 31;
  // 지우고 다시 추가하면 이번 달에 두 번 등록되므로 기본으로 꺼 둡니다
  const already = !editing && hasFixedEntry(data, item, todayStr().slice(0, 7));
  const thisMonth = fromNow ?? !already;
  const show = (f: Fixed | null, isOpen: boolean) => {
    setEditing(f);
    setItem(f?.item ?? '');
    setAmount(f?.amount ? String(f.amount) : '');
    setDay(f ? String(f.day) : '');
    setFromNow(null);
    setOpen(isOpen);
  };

  return (
    <section className="card fixed-card">
      <h2>매달 자동 등록 <button className="link" onClick={() => show(null, !open)}>{open ? '닫기' : '+ 추가'}</button></h2>
      {data.fixed.length === 0 && !open && <p className="empty">월세·구독료를 넣어 두면 날짜에 맞춰 내역에 자동으로 들어가요.</p>}
      <ul>
        {[...data.fixed].sort((a, b) => a.day - b.day).map((f) => (
          <li key={f.id} className="fixed-row">
            <span className="entry-name">{f.item}<small>매월 {f.day}일 · {f.category}</small></span>
            <b>{won(f.amount)}</b>
            <button className="link" aria-label={`${f.item} 자동 등록 수정`} disabled={busy} onClick={() => show(f, true)}>수정</button>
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
            // 분류를 따로 바꾸지 않았다면 바뀐 이름에 맞춰 다시 짐작합니다
            const guessed = editing && editing.item !== item.trim() && editing.category === classify(editing.item, data.rules);
            const ok = editing ? await onEdit(editing, {
              ...editing, item: item.trim(), amount: n, day: d, category: guessed ? classify(item, data.rules) : editing.category,
            }) : await onSave({
              id: retryId.idFor(item.trim(), n, d, thisMonth), item: item.trim(), amount: n, day: d,
              category: classify(item, data.rules),
              lastMonth: thisMonth ? addMonths(now, -1) : now,
            });
            if (ok) {
              retryId.done();
              show(null, false);
            }
          }}
        >
          <input aria-label="고정 항목" placeholder="항목 (예: 월세)" value={item} onChange={(e) => setItem(e.target.value)} />
          <input aria-label="고정 금액" placeholder="얼마" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value)} />
          <label>매월 <input aria-label="매월 며칠" type="number" min={1} max={31} value={day} onChange={(e) => setDay(e.target.value)} /> 일</label>
          {editing
            ? <p className="help fixed-note">다음 등록부터 바뀐 내용으로 들어가요. 이미 등록된 내역은 바뀌지 않아요.</p>
            : <label className="row check"><input type="checkbox" checked={thisMonth} onChange={(e) => setFromNow(e.target.checked)} /> 이번 달부터 등록</label>}
          {already && <p className="help fixed-note">이번 달에 '{item.trim()}' 고정 지출이 이미 등록되어 있어요. {thisMonth ? '이대로 저장하면 이번 달에 두 번 들어가요.' : '그래서 다음 달부터 등록하도록 꺼 두었어요.'}</p>}
          <button className="primary" disabled={!valid || busy}>저장</button>
        </form>
      )}
    </section>
  );
}
