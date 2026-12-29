import { GoogleStore, LocalStore } from '../store';
import { copyTables } from '../ledger/ledger';
import { LocalTables, TABLE_NAMES, type GoogleSheetTables } from '../ledger/tables';

/** 구글에 연결하기 전 이 기기에만 저장한 일정과 가계부를 구글로 옮기기 */

export type LocalPart = 'items' | 'ledger';

/** 옮기지 않겠다고 답한 항목들. 새로 적은 것이 없으면 다시 묻지 않습니다 */
const DECLINED_KEY = 'pa.move.declined.v1';

async function localKeys(part: LocalPart): Promise<string[]> {
  if (part === 'items') return new LocalStore().exportRecords().map((r) => r.id);
  const all = await new LocalTables().readAll();
  return TABLE_NAMES.flatMap((t) => all[t].map((r) => `${t}:${r[0]}`));
}

function declined(): Partial<Record<LocalPart, string[]>> {
  try {
    return JSON.parse(localStorage.getItem(DECLINED_KEY) || '{}');
  } catch {
    return {};
  }
}

/** 이 기기에만 있는 일정 수와 가계부 내역 수. 가계부는 예산·분류만 있어도 있는 것으로 봅니다 */
export async function countLocal(): Promise<{ items: number; ledger: number; hasLedger: boolean }> {
  return {
    items: (await localKeys('items')).length,
    ledger: (await new LocalTables().readAll()).내역.length,
    hasLedger: (await localKeys('ledger')).length > 0,
  };
}

/** 옮길 가계부를 부르는 말. 내역 없이 고정 지출이나 예산만 있으면 '0건'이라고 하지 않습니다 */
export const ledgerName = (entries: number): string => (entries ? `가계부 내역 ${entries}건` : '가계부의 고정 지출·예산·분류 설정');

/** 옮길지 물어봐야 하는지: 이전에 거절한 뒤 새로 적은 것이 있을 때만 */
export async function shouldAsk(part: LocalPart): Promise<boolean> {
  const no = new Set(declined()[part]);
  // 'fix-'는 고정 지출에서 저절로 생긴 내역이라 새로 적은 것으로 보지 않습니다
  return (await localKeys(part)).some((k) => !no.has(k) && !k.startsWith('내역:fix-'));
}

export async function rememberDeclined(part: LocalPart): Promise<void> {
  localStorage.setItem(DECLINED_KEY, JSON.stringify({ ...declined(), [part]: await localKeys(part) }));
}

/** 구글 일정 id로 쓸 수 있는 글자(0-9, a-f)로 바꾸기 */
const toEventId = (id: string) => [...new TextEncoder().encode(id)].map((b) => b.toString(16).padStart(2, '0')).join('');

/**
 * 일정 옮기기. 하나가 저장될 때마다 기기의 그 항목을 지웁니다.
 * 중간에 끊기면 남은 것만 다시 옮기므로, 그 사이 구글에서 고친 내용을 덮지 않습니다.
 */
export async function moveItems(calendarId: string): Promise<number> {
  const local = new LocalStore();
  const records = local.exportRecords();
  const google = new GoogleStore(calendarId);
  for (const { id, exdates, ...input } of records) {
    await google.importItem(input, toEventId(id), exdates);
    local.drop(id);
  }
  return records.length;
}

/** 가계부 옮기기. 표 하나가 저장될 때마다 기기의 그 표를 비웁니다. 실패하면 나머지는 그대로 둡니다 */
export async function moveLedger(to: GoogleSheetTables, keepExisting = false): Promise<number> {
  const local = new LocalTables();
  return copyTables(local, to, keepExisting, (t) => local.clearTable(t));
}
