import { useCallback, useMemo, useState } from 'react';
import type { Item, ItemInput, ItemType, Scope } from './types';
import { loadSettings, saveSettings, type Settings } from './settings';
import { createStore, GoogleStore, LocalStore } from './store';
import { AuthError, getToken, hasLedgerScope, signIn, signOut } from './google/auth';
import { ensureCalendar } from './google/api';
import { addDays, startOfDay, toDateStr, toLocalIso } from './lib/date';
import { defaultAllDayReminders, newDraft } from './lib/draft';
import { deviceName } from './lib/platform';
import { copyTables } from './ledger/ledger';
import { GoogleSheetTables, LocalTables } from './ledger/tables';
import { useNotifier } from './notify/notifier';
import CalendarView from './components/CalendarView';
import Sidebar from './components/Sidebar';
import QuickAdd from './components/QuickAdd';
import LedgerView from './components/LedgerView';
import ItemEditor from './components/ItemEditor';
import SettingsDialog from './components/SettingsDialog';

interface EditorState {
  original?: Item;
  draft: ItemInput;
}

/** 폰에서는 세 탭, PC에서는 '오늘'과 '캘린더'가 한 화면 */
type View = 'today' | 'calendar' | 'ledger';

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
  const store = useMemo(() => createStore(settings), [settings.mode, settings.calendarId]); // eslint-disable-line react-hooks/exhaustive-deps
  const [rev, setRev] = useState(0);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [view, setView] = useState<View>('today');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [authNeeded, setAuthNeeded] = useState(() => settings.mode === 'google' && !getToken());
  const [toasts, setToasts] = useState<Toast[]>([]);

  const bump = () => setRev((r) => r + 1);

  const toast = useCallback((msg: string, kind: Toast['kind'] = 'info') => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, msg, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'error' ? 8000 : 5000);
  }, []);

  const handleError = useCallback(
    (e: unknown) => {
      if (e instanceof AuthError) setAuthNeeded(true);
      else toast(e instanceof Error ? e.message : String(e), 'error');
    },
    [toast],
  );

  /** 저장소 작업 공통 처리: 오류 표시 후 다시 throw (편집창이 닫히지 않도록) */
  const act = async (fn: () => Promise<void>, ok?: string) => {
    try {
      await fn();
      bump();
      if (ok) toast(ok);
    } catch (e) {
      handleError(e);
      throw e;
    }
  };

  const applySettings = (s: Settings) => {
    saveSettings(s);
    setSettings(s);
  };

  useNotifier(store, settings, rev, toast);

  // ---- 편집 ----
  const openNew = (type: ItemType, start?: Date, end?: Date, allDay?: boolean) =>
    setEditor({ draft: newDraft(type, { start, end, allDay, defaultReminder: settings.defaultReminder }) });

  const openItem = (item: Item) => setEditor({ original: item, draft: itemToInput(item) });

  const save = (next: ItemInput, scope: Scope) =>
    act(
      () => (editor?.original ? store.update(editor.original, next, scope) : store.create(next)),
      editor?.original ? '저장했습니다' : '추가했습니다',
    );

  const remove = (scope: Scope) => act(() => store.remove(editor!.original!, scope), '삭제했습니다');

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

  const quickAdd = (draft: ItemInput) => act(() => store.create(draft), `추가했습니다: ${draft.title}`);

  // ---- 구글 연결 ----
  const connect = async (s: Settings) => {
    setConnecting(true);
    try {
      await signIn(s.googleClientId);
      const calendarId = await ensureCalendar(s.calendarName, s.calendarId);
      const local = new LocalStore();
      const records = local.exportRecords();
      if (records.length && confirm(`이 ${deviceName()}에만 저장된 ${records.length}개 항목을 구글 캘린더로 옮길까요?`)) {
        const g = new GoogleStore(calendarId);
        for (const { id: _id, exdates: _ex, ...input } of records) await g.create(input);
        local.clearAll();
      }
      applySettings({ ...s, mode: 'google', calendarId });
      setAuthNeeded(false);
      await moveLedger();
      toast('구글 캘린더에 연결되었습니다');
    } catch (e) {
      handleError(e);
    } finally {
      setConnecting(false);
    }
  };

  /** 연결 전에 이 기기에만 적어 둔 가계부가 있으면 구글 시트로 옮기기 */
  const moveLedger = async () => {
    const local = new LocalTables();
    const all = await local.readAll();
    if (!hasLedgerScope() || !Object.values(all).some((rows) => rows.length)) return;
    try {
      const n = await copyTables(local, new GoogleSheetTables());
      local.clearAll();
      toast(`가계부 내역 ${n}건을 구글 시트로 옮겼습니다`);
    } catch (e) {
      handleError(e); // 실패하면 기기의 내역은 그대로 남습니다
    }
  };

  const reconnect = async () => {
    try {
      await signIn(settings.googleClientId);
      setAuthNeeded(false);
      await moveLedger();
      bump();
    } catch (e) {
      handleError(e);
    }
  };

  const disconnect = async () => {
    if (!confirm('구글 연결을 해제할까요? 구글 캘린더의 데이터는 그대로 남고, 앱은 로컬 모드로 바뀝니다.')) return;
    await signOut();
    applySettings({ ...settings, mode: 'local' });
    setAuthNeeded(false);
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
      handleError(e);
    }
  };

  return (
    <div className="app">
      <header className="topbar">
        <h1>🗓 개인 일정 비서</h1>
        <span className={`badge ${settings.mode === 'google' ? (authNeeded ? 'warn' : 'ok') : ''}`}>
          {settings.mode === 'google' ? (authNeeded ? '구글 재연결 필요' : '구글 캘린더 동기화') : `로컬 모드 (이 ${deviceName()}에만 저장)`}
        </span>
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

      {authNeeded && (
        <div className="banner">
          구글 연결이 만료되었습니다(보안상 약 1시간마다 갱신 필요).
          <button className="primary" onClick={reconnect}>다시 연결</button>
        </div>
      )}

      {view === 'ledger' && (
        <LedgerView
          google={settings.mode === 'google'}
          ready={settings.mode === 'local' || (!authNeeded && hasLedgerScope())}
          rev={rev}
          onGrant={() => {
            if (settings.mode === 'google') reconnect();
            else if (settings.googleClientId) connect(settings);
            else setSettingsOpen(true);
          }}
          onToast={toast}
          onError={handleError}
        />
      )}

      {view !== 'ledger' && (
        <QuickAdd
          defaultReminder={settings.defaultReminder}
          onAdd={quickAdd}
          onDetail={(draft) => setEditor({ draft })}
        />
      )}

      <main className={`layout view-${view}`}>
        <div className="calendar">
          <CalendarView
            store={store}
            rev={rev}
            view={view}
            onOpen={openItem}
            onSelectRange={(s, e, allDay) => openNew('event', s, e, allDay)}
            onMove={move}
            onError={handleError}
          />
        </div>
        <Sidebar
          store={store}
          rev={rev}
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
          onExport={exportData}
          onClose={() => setSettingsOpen(false)}
        />
      )}

      <div className="toasts">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`}>{t.msg}</div>
        ))}
      </div>
    </div>
  );
}
