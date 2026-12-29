import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Item, ItemInput, ItemType, Scope } from './types';
import { loadSettings, saveSettings, type Settings } from './settings';
import { createStore } from './store';
import { getToken, hasLedgerScope, needsSignIn, signIn, signOut } from './google/auth';
import { AccountError, AuthError, CanceledError, DeletedError, failText, isTrouble, LedgerMissingError } from './google/errors';
import { checkCalendar, createCalendar, findCalendar } from './google/api';
import { addDays, startOfDay, toDateStr, toLocalIso } from './lib/date';
import { defaultAllDayReminders, newDraft } from './lib/draft';
import { afterCancel, localOnlyWarning, rememberLinked } from './lib/linkState';
import { countLocal, ledgerName, moveItems, moveLedger, rememberDeclined, shouldAsk } from './lib/moveLocal';
import { deviceName, isApp } from './lib/platform';
import { forgetLedgerFile, GoogleSheetTables } from './ledger/tables';
import { useNotifier } from './notify/notifier';
import CalendarView from './components/CalendarView';
import Sidebar from './components/Sidebar';
import QuickAdd from './components/QuickAdd';
import LedgerView, { emptyDraft, type LedgerDraft } from './components/LedgerView';
import AskDialog, { type Question } from './components/AskDialog';
import ItemEditor from './components/ItemEditor';
import SettingsDialog from './components/SettingsDialog';

interface EditorState {
  original?: Item;
  draft: ItemInput;
}

/** 폰에서는 세 탭, PC에서는 '오늘'과 '캘린더'가 한 화면 */
type View = 'today' | 'calendar' | 'ledger';

/** 화면으로 돌아왔을 때 일정을 다시 읽는 최소 간격 */
const REFRESH_GAP = 15_000;

interface Toast {
  id: number;
  msg: string;
  kind: 'info' | 'error';
}

function itemToInput(i: Item): ItemInput {
  const { id: _id, seriesId: _s, ...rest } = i;
  return rest;
}

export default function App() {
  const [settings, setSettings] = useState<Settings>(loadSettings);
  /** 앱에서 구글에 새로 연결할 때마다 바뀜 (저장소를 새로 만들어 다시 읽음) */
  const [session, setSession] = useState(0);
  /** 앱에서 구글 계정이 바뀔 때마다 바뀜 (화면에 남은 이전 계정 내용을 비움) */
  const [account, setAccount] = useState(0);
  const store = useMemo(() => createStore(settings), [settings.mode, settings.calendarId, session, account]); // eslint-disable-line react-hooks/exhaustive-deps
  const [rev, setRev] = useState(0);
  /** 화면으로 돌아와 일정만 다시 읽을 때 바뀜 (가계부는 스스로 다시 읽음) */
  const [fresh, setFresh] = useState(0);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [view, setView] = useState<View>('today');
  const viewNow = useRef(view);
  viewNow.current = view;
  /** 가계부 입력 줄에 적던 글. 다른 탭에 다녀와도 남도록 여기 둡니다 */
  const [ledgerDraft, setLedgerDraft] = useState<LedgerDraft>(emptyDraft);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [authNeeded, setAuthNeeded] = useState(() => settings.mode === 'google' && needsSignIn());
  /** 인터넷이나 구글 문제로 내용을 불러오지 못한 이유 (빈 값이면 정상) */
  const [loadError, setLoadError] = useState('');
  /** 앱에서 저장된 캘린더가 지금 계정에 없음 */
  const [wrongAccount, setWrongAccount] = useState(false);
  const [question, setQuestion] = useState<Question | null>(null);
  /** 앱에서 연결하는 중 */
  const linking = useRef(false);
  const [toasts, setToasts] = useState<Toast[]>([]);

  const bump = () => setRev((r) => r + 1);

  const toast = useCallback((msg: string, kind: Toast['kind'] = 'info') => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.filter((x) => x.msg !== msg), { id, msg, kind }]); // 같은 말은 하나만
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'error' ? 8000 : 5000);
  }, []);

  const handleError = useCallback(
    (e: unknown) => {
      if (linking.current) return; // 계정이 바뀌는 중에 읽은 결과는 믿을 수 없고, 끝나면 다시 읽습니다
      if (e instanceof AuthError) setAuthNeeded(true);
      else if (e instanceof AccountError) setWrongAccount(true);
      else if (isTrouble(e)) setLoadError(e.message); // 배너로 안내
      else toast(e instanceof Error ? e.message : String(e), 'error');
    },
    [toast],
  );

  /** 불러오기가 아니라 버튼을 눌러 한 일이 실패했을 때: 배너 대신 알림으로 */
  const handleActionError = (e: unknown) => (isTrouble(e) ? toast(e.message, 'error') : handleError(e));

  /**
   * 저장소 작업 공통 처리: 오류 표시 후 다시 throw (편집창이 닫히지 않도록)
   * inline: 입력 칸 옆에 실패를 직접 보여 주고 있는지. 그때는 저장 버튼을 가리지 않게 알림을 따로 띄우지 않습니다
   */
  const act = async (fn: () => Promise<void>, ok?: string, inline: () => boolean = () => false) => {
    try {
      await fn();
      bump();
      if (ok) toast(ok);
    } catch (e) {
      if (e instanceof AuthError || e instanceof AccountError) handleError(e);
      if (!inline()) toast(failText(e), 'error');
      if (e instanceof DeletedError) bump(); // 지워진 일정을 화면에서도 없앰
      throw e;
    }
  };

  const applySettings = (s: Settings) => {
    saveSettings(s);
    setSettings(s);
  };

  useNotifier(store, settings, rev + fresh, toast);

  const lastRead = useRef(Date.now());
  const retryLoad = useCallback(() => {
    if (linking.current) return; // 연결이 끝나면 다시 읽습니다
    lastRead.current = Date.now();
    setLoadError('');
    setRev((r) => r + 1);
  }, []);

  // 인터넷이 돌아오거나 이 화면으로 돌아오면 다시 읽기 (열어 둔 편집 창은 그대로)
  useEffect(() => {
    if (authNeeded || wrongAccount) return;
    const back = () => {
      const since = Date.now() - lastRead.current;
      if (document.visibilityState !== 'visible' || linking.current) return;
      if (loadError && since > 1_000) retryLoad();
      else if (since > REFRESH_GAP) {
        lastRead.current = Date.now();
        setFresh((n) => n + 1);
      }
    };
    window.addEventListener('online', retryLoad);
    window.addEventListener('focus', back);
    document.addEventListener('visibilitychange', back);
    return () => {
      window.removeEventListener('online', retryLoad);
      window.removeEventListener('focus', back);
      document.removeEventListener('visibilitychange', back);
    };
  }, [loadError, authNeeded, wrongAccount, retryLoad]);

  // ---- 편집 ----
  const openNew = (type: ItemType, start?: Date, end?: Date, allDay?: boolean) =>
    setEditor({ draft: newDraft(type, { start, end, allDay, defaultReminder: settings.defaultReminder }) });

  const openItem = (item: Item) => setEditor({ original: item, draft: itemToInput(item) });

  const save = (next: ItemInput, scope: Scope) =>
    act(
      () => (editor?.original ? store.update(editor.original, next, scope) : store.create(next)),
      editor?.original ? '저장했습니다' : '추가했습니다',
      () => true,
    );

  const remove = (scope: Scope) => act(() => store.remove(editor!.original!, scope), '삭제했습니다', () => true);

  const toggleDone = (item: Item) =>
    act(() => store.update(item, { ...itemToInput(item), done: !item.done }, 'this')).catch(() => undefined);

  const move = (item: Item, start: Date, end: Date, allDay: boolean) =>
    act(() =>
      store.update(
        item,
        {
          ...itemToInput(item),
          allDay,
          start: allDay ? toDateStr(start) : toLocalIso(start),
          end: allDay ? toDateStr(end) : toLocalIso(end),
          reminders: allDay === item.allDay ? item.reminders : allDay ? defaultAllDayReminders(item.type) : [settings.defaultReminder],
        },
        'this',
      ),
    );

  // 저장하는 동안 가계부 탭으로 갔다면 입력 칸 옆의 안내가 보이지 않으므로 알림으로 알립니다
  const quickAdd = (draft: ItemInput) =>
    act(() => store.create(draft), `추가했습니다: ${draft.title}`, () => viewNow.current !== 'ledger');

  // ---- 구글 연결 ----
  const connect = async (s: Settings) => {
    if (isApp()) return connectApp(s);
    setConnecting(true);
    try {
      await signIn(s.googleClientId);
      const calendarId = (await findCalendar(s.calendarName, s.calendarId)) ?? (await createCalendar(s.calendarName));
      const { items } = await countLocal();
      if (items && confirm(`이 ${deviceName()}에만 저장된 ${items}개 항목을 구글 캘린더로 옮길까요?`)) {
        try {
          await moveItems(calendarId);
        } catch (e) {
          const left = (await countLocal()).items;
          if (left < items) toast(`${items - left}개는 구글 캘린더로 옮겼고 ${left}개는 이 ${deviceName()}에 남아 있어요. 다시 연결하면 이어서 옮깁니다.`, 'error');
          throw e;
        }
      }
      applySettings({ ...s, mode: 'google', calendarId });
      setAuthNeeded(false);
      await moveWebLedger();
      setLoadError('');
      toast('구글 캘린더에 연결되었습니다');
    } catch (e) {
      handleActionError(e);
    } finally {
      setConnecting(false);
    }
  };

  /** 웹: 연결 전에 이 브라우저에만 적어 둔 가계부가 있으면 구글 시트로 옮기기 */
  const moveWebLedger = async () => {
    if (!hasLedgerScope() || !(await countLocal()).hasLedger) return;
    try {
      const n = await moveLedger(new GoogleSheetTables());
      toast(`${ledgerName(n)}을 구글 시트로 옮겼습니다`);
    } catch (e) {
      handleActionError(e); // 실패하면 기기의 내역은 그대로 남습니다
    }
  };

  /** 앱: 질문 창을 띄우고 고른 값을 기다립니다. 취소하면 null */
  const ask = (q: Omit<Question, 'answer'>) =>
    new Promise<string | null>((resolve) =>
      setQuestion({
        ...q,
        answer: (v) => {
          setQuestion(null);
          resolve(v);
        },
      }),
    );

  /**
   * 앱: 처음 연결, 다시 연결, 계정 바꾸기. 다른 구글 계정을 골랐을 수 있으므로
   * 캘린더를 못 찾으면 만들기 전에 묻고, 거절하면 로컬 모드로 둡니다.
   */
  const connectApp = async (s: Settings, selectAccount = false): Promise<void> => {
    if (linking.current) return;
    linking.current = true;
    setConnecting(true);
    let switched = false; // 계정 선택 화면에서 실제로 계정을 고름
    let signedIn = false;
    let again = false;
    const toLocal = async (msg: string, kind?: Toast['kind']) => {
      await signOut();
      // 계정을 바꿨다면 이전 계정의 캘린더 id는 쓰지 않습니다
      applySettings({ ...s, mode: 'local', calendarId: switched ? '' : s.calendarId });
      if (switched) {
        forgetLedgerFile();
        forgetScreen();
      }
      setWrongAccount(false);
      setAuthNeeded(false);
      setLoadError('');
      toast(msg, kind);
    };
    try {
      let calendarId: string | null = null;
      for (let select = selectAccount; !calendarId; select = true) {
        try {
          await signIn('', select);
          signedIn = true;
          switched ||= select;
        } catch (e) {
          // 못 찾았다는 질문에서 계정을 고르다 닫으면 그 질문으로 돌아갑니다
          if (!(signedIn && e instanceof CanceledError)) throw e;
        }
        const saved = switched ? '' : s.calendarId;
        const found = await findCalendar(s.calendarName, saved);
        if (found && (!saved || found === saved)) {
          calendarId = found;
          break;
        }
        const choice = await ask(found
          ? {
              title: '전에 쓰던 캘린더가 아니에요',
              text: `전에 쓰던 캘린더는 이 구글 계정에 없고, 이름이 같은 다른 「${s.calendarName}」 캘린더가 있어요.\n다른 구글 계정을 골랐을 수 있어요.`,
              choices: [{ value: 'other', label: '다른 계정 고르기' }, { value: 'go', label: '이 캘린더에 연결' }],
            }
          : {
              title: '캘린더를 찾지 못했어요',
              text: `이 구글 계정에 「${s.calendarName}」 캘린더가 없어요.\n웹에서 이미 쓰고 있었다면 다른 구글 계정을 골랐을 수 있어요. 처음 쓸 때만 새로 만들어 주세요.`,
              choices: [{ value: 'other', label: '다른 계정 고르기' }, { value: 'go', label: '처음 써요, 새로 만들기' }],
            });
        if (!choice && afterCancel(settings.mode, switched) === 'blocked') {
          setAuthNeeded(false);
          setLoadError('');
          setWrongAccount(true);
          toast('아무것도 바꾸지 않았어요. 계정을 다시 고를 때까지 일정을 읽거나 저장하지 않아요');
          return bump();
        }
        if (!choice) return await toLocal('아무것도 만들지 않았어요. 지금은 이 폰에만 저장하는 로컬 모드예요');
        if (choice === 'go') calendarId = found ?? (await createCalendar(s.calendarName));
      }
      const changed = switched || (!!s.calendarId && s.calendarId !== calendarId);
      if (changed) forgetLedgerFile();
      // 가계부도 지금 찾아 정해 둡니다. 못 찾거나 끊기면 가계부 화면에서 안내합니다
      if (hasLedgerScope()) await new GoogleSheetTables().connect().catch(() => undefined);
      applySettings({ ...s, mode: 'google', calendarId });
      rememberLinked();
      // 같은 캘린더로 돌아온 것이면 적던 창을 그대로 둡니다
      if (changed && s.calendarId !== calendarId) forgetScreen();
      setWrongAccount(false);
      setAuthNeeded(false);
      setLoadError('');
      setSession((n) => n + 1);
      toast(hasLedgerScope()
        ? '구글에 연결되었습니다'
        : '일정은 구글에 연결되었습니다. 가계부를 쓰려면 드라이브 권한도 허용해 주세요');
      signedIn = false; // 연결이 끝남: 이 뒤의 오류로 연결을 되돌리지 않습니다
      again = await offerMoves(calendarId);
      bump();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      // 계정은 바뀌었는데 캘린더를 확인하지 못함: 두 계정이 섞이지 않게 연결을 풉니다
      if (switched && signedIn) await toLocal(`새 계정을 확인하지 못해 로컬 모드로 두었어요. 다시 연결해 주세요. (${msg})`, 'error');
      else toast(msg, e instanceof CanceledError ? 'info' : 'error');
      bump();
    } finally {
      linking.current = false;
      setConnecting(false);
    }
    if (again) await connectApp(s, true);
  };

  /** 계정이 바뀌었을 때 화면에 남은 이전 계정의 내용을 모두 비우고 새로 읽기 */
  const forgetScreen = () => {
    setEditor((e) => (e && !e.original ? e : null)); // 새로 적던 글은 어느 계정에도 속하지 않으므로 남깁니다
    setAccount((n) => n + 1);
  };

  /** 앱: 폰에만 있는 일정과 가계부를 옮길지 각각 묻기. always면 전에 거절한 것도 다시 묻습니다. 다른 계정을 고르겠다고 하면 true */
  const offerMoves = async (calendarId: string, always = false): Promise<boolean> => {
    const { items, ledger, hasLedger } = await countLocal();
    const keep = "시험으로 적은 것이라면 '취소'를 눌러 주세요. 지우지 않고 이 폰에 그대로 둡니다.";
    let other = false;
    const failed = (what: string, e: unknown) => {
      if (e instanceof AuthError) setAuthNeeded(true);
      toast(`${what} 모두 옮기지 못했어요. 못 옮긴 내용은 폰에 그대로 있으니 설정에서 다시 옮겨 주세요. (${e instanceof Error ? e.message : e})`, 'error');
    };

    if (items && (always || (await shouldAsk('items')))) {
      if (confirm(`이 폰에만 저장된 일정·할 일 ${items}개를 구글 캘린더로 옮길까요?\n\n${keep}`)) {
        try {
          toast(`일정·할 일 ${await moveItems(calendarId)}개를 구글 캘린더로 옮겼습니다`);
        } catch (e) {
          failed('일정을', e);
        }
      } else await rememberDeclined('items');
    }

    if (always && hasLedger && !hasLedgerScope()) toast('가계부를 옮기려면 먼저 가계부 화면에서 드라이브 권한을 허용해 주세요');
    if (!hasLedger || !hasLedgerScope() || !(always || (await shouldAsk('ledger')))) return false;
    if (!confirm(`이 폰에만 저장된 ${ledgerName(ledger)}을 구글 시트로 옮길까요?\n\n${keep}`)) {
      await rememberDeclined('ledger');
      return false;
    }
    const tables = new GoogleSheetTables();
    try {
      await tables.url().catch(async (e) => {
        if (!(e instanceof LedgerMissingError)) throw e;
        const choice = await ask({
          title: '기존 가계부를 찾지 못했어요',
          text: '웹에서 가계부를 쓰고 있었다면 다른 구글 계정을 골랐을 수 있어요. 처음 쓸 때만 새로 만들어 주세요.',
          choices: [{ value: 'other', label: '다른 계정 고르기' }, { value: 'go', label: '처음 써요, 새로 만들기' }],
        });
        other = choice === 'other';
        if (choice !== 'go') throw e;
        await tables.create();
      });
      toast(`${ledgerName(await moveLedger(tables, true))}을 구글 시트로 옮겼습니다`);
    } catch (e) {
      if (other) return true;
      if (e instanceof LedgerMissingError) toast('가계부를 만들지 않았어요. 폰에 적은 내역은 그대로 있어요');
      else failed('가계부를', e);
    }
    return false;
  };

  /** 설정의 '구글로 옮기기' */
  const moveNow = async () => {
    let other = false;
    setConnecting(true);
    try {
      await checkCalendar(settings.calendarId); // 다른 계정으로 옮기지 않기
      await getToken(); // 가계부 권한이 있는지 알려면 토큰이 있어야 합니다
      other = await offerMoves(settings.calendarId, true);
      bump();
    } catch (e) {
      handleActionError(e);
    } finally {
      setConnecting(false);
    }
    if (other) await connectApp(settings, true);
  };

  const reconnect = async () => {
    if (isApp()) return connectApp(settings);
    try {
      await signIn(settings.googleClientId);
      setAuthNeeded(false);
      await moveWebLedger();
      retryLoad();
    } catch (e) {
      handleActionError(e);
    }
  };

  const disconnect = async () => {
    if (!confirm(isApp()
      ? '구글 연결을 해제할까요? 구글에 저장된 일정과 가계부는 그대로 남고, 이 폰의 앱만 로컬 모드로 바뀝니다. 웹 연결은 그대로예요.'
      : '구글 연결을 해제할까요? 구글 캘린더의 데이터는 그대로 남고, 앱은 로컬 모드로 바뀝니다.')) return;
    await signOut();
    applySettings({ ...settings, mode: 'local' });
    setAuthNeeded(false);
    setLoadError('');
    setWrongAccount(false);
  };

  const exportData = async () => {
    try {
      const today = startOfDay(new Date());
      const items = await store.list(addDays(today, -365), addDays(today, 366));
      const blob = new Blob([JSON.stringify(items, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `일정-백업-${toDateStr(today)}.json`;
      a.click();
      URL.revokeObjectURL(a.href);
    } catch (e) {
      handleActionError(e);
    }
  };

  const google = settings.mode === 'google';
  const badge = !google
    ? { kind: '', text: `로컬 모드 (이 ${deviceName()}에만 저장)` }
    : authNeeded
      ? { kind: 'warn', text: '구글 재연결 필요' }
      : wrongAccount || loadError
        ? { kind: 'warn', text: '구글 확인 필요' }
        : { kind: 'ok', text: '구글 캘린더 동기화' };

  return (
    <div className="app">
      <header className="topbar">
        <h1>🗓 개인 일정 비서</h1>
        <span className={`badge ${badge.kind}`}>{badge.text}</span>
        <span className="spacer" />
        {view !== 'ledger' && (
          <>
            <button className="primary" onClick={() => openNew('event')}>+ 일정</button>
            <button className="task-btn" onClick={() => openNew('task')}>+ 할 일</button>
          </>
        )}
        <button onClick={() => setSettingsOpen(true)} title="설정">⚙ 설정</button>
      </header>

      <nav className="tabs">
        <button className={`only-phone ${view === 'today' ? 'on' : ''}`} onClick={() => setView('today')}>☀ 오늘</button>
        <button className={`only-phone ${view === 'calendar' ? 'on' : ''}`} onClick={() => setView('calendar')}>📅 캘린더</button>
        <button className={`only-pc ${view !== 'ledger' ? 'on' : ''}`} onClick={() => setView('today')}>📅 일정</button>
        <button className={view === 'ledger' ? 'on' : ''} onClick={() => setView('ledger')}>💰 가계부</button>
      </nav>

      {authNeeded && (settings.mode === 'google' || !isApp()) && (
        <div className="banner">
          {isApp()
            ? '구글 연결을 다시 허용해야 해요. 그동안은 일정을 불러오거나 저장할 수 없어요.'
            : '구글 연결이 만료되었습니다(보안상 약 1시간마다 갱신 필요).'}
          <button className="primary" disabled={isApp() && connecting} onClick={reconnect}>다시 연결</button>
        </div>
      )}
      {wrongAccount && !authNeeded && settings.mode === 'google' && (
        <div className="banner" role="alert">
          <span>다른 구글 계정으로 연결된 것 같아요. 계정을 다시 골라 주세요. 그동안 일정을 읽거나 저장하지 않아요.</span>
          <button className="primary" disabled={connecting} onClick={() => connectApp(settings, true)}>계정 고르기</button>
          <button disabled={connecting} onClick={() => connectApp(settings)}>다시 찾기</button>
        </div>
      )}
      {view !== 'ledger' && localOnlyWarning(isApp(), settings.mode) && (
        <div className="banner">
          <span>구글에 연결되지 않아 <b>이 폰에만 저장 중</b>이에요. 웹과 갤럭시 캘린더에는 보이지 않아요.</span>
          <button className="primary" disabled={connecting} onClick={() => connectApp(settings)}>구글 연결</button>
        </div>
      )}
      {loadError && !authNeeded && !wrongAccount && settings.mode === 'google' && (
        <div className="banner" role="alert">
          <span>내용을 불러오지 못했어요. {loadError}</span>
          <button className="primary" onClick={retryLoad}>다시 시도</button>
        </div>
      )}

      {view === 'ledger' && (
        <LedgerView
          key={account}
          google={settings.mode === 'google'}
          ready={settings.mode === 'local' || (!authNeeded && (isApp() || hasLedgerScope()))}
          session={session}
          rev={rev}
          draft={ledgerDraft}
          onDraft={setLedgerDraft}
          onSavedAway={bump}
          onGrant={() => {
            if (settings.mode === 'google') reconnect();
            else if (isApp() || settings.googleClientId) connect(settings);
            else setSettingsOpen(true);
          }}
          locked={isApp() && connecting}
          onCheckAccount={() => checkCalendar(settings.calendarId)}
          onOtherAccount={() => connectApp(settings, true)}
          onToast={toast}
          onError={handleError}
        />
      )}

      {/* 적던 글이 사라지지 않게, 가계부 탭에서는 없애지 않고 숨깁니다 */}
      <div hidden={view === 'ledger'}>
        <QuickAdd
          defaultReminder={settings.defaultReminder}
          onAdd={quickAdd}
          onDetail={(draft) => setEditor({ draft })}
        />
      </div>

      <main className={`layout view-${view}`}>
        <div className="calendar">
          <CalendarView
            key={account}
            store={store}
            rev={rev + fresh}
            view={view}
            onOpen={openItem}
            onDateClick={(date, allDay) => openNew('event', date, undefined, allDay)}
            onSelectRange={(s, e, allDay) => openNew('event', s, e, allDay)}
            onMove={move}
            onError={handleError}
          />
        </div>
        <Sidebar
          key={account}
          store={store}
          rev={rev + fresh}
          unknown={google && (authNeeded || wrongAccount || !!loadError)}
          onRefresh={retryLoad}
          onOpen={openItem}
          onToggleDone={toggleDone}
          onError={handleError}
        />
      </main>

      {editor && (
        <ItemEditor
          key={editor.original?.id ?? 'new'}
          original={editor.original}
          draft={editor.draft}
          defaultReminder={settings.defaultReminder}
          needsReconnect={google && (authNeeded || wrongAccount)}
          onReconnect={() => (wrongAccount && !authNeeded ? connectApp(settings, true) : reconnect())}
          onSave={save}
          onDelete={editor.original ? remove : undefined}
          onClose={() => setEditor(null)}
        />
      )}

      {settingsOpen && (
        <SettingsDialog
          settings={settings}
          connecting={connecting}
          onChange={applySettings}
          onConnect={connect}
          onDisconnect={disconnect}
          onOtherAccount={(s) => connectApp(s, true)}
          onMoveLocal={moveNow}
          onExport={exportData}
          onClose={() => setSettingsOpen(false)}
        />
      )}

      {question && <AskDialog {...question} />}

      <div className="toasts">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`}>{t.msg}</div>
        ))}
      </div>
    </div>
  );
}
