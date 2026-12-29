import { gapi } from '../google/api';
import { getToken, hasLedgerScope } from '../google/auth';
import { AccountError, ApiError, LedgerGoneError, LedgerMissingError, LedgerScopeError } from '../google/errors';
import { isApp } from '../lib/platform';

/**
 * 가계부 저장 방식. 표마다 A열이 고유 키이고, 1행은 제목입니다.
 * 로컬(브라우저)과 구글 시트가 같은 모양이라 가계부 규칙은 LedgerStore 한 곳에만 있습니다.
 */
export const TABLES = {
  내역: ['id', '날짜', '구분', '항목', '금액', '분류', '메모'],
  고정지출: ['id', '항목', '금액', '분류', '매월 며칠', '마지막 등록 월'],
  분류규칙: ['항목', '분류'],
  설정: ['이름', '값'],
} as const;

export type TableName = keyof typeof TABLES;
export type Row = (string | number)[];
export type AllRows = Record<TableName, Row[]>;
export const TABLE_NAMES = Object.keys(TABLES) as TableName[];

export interface TableBackend {
  readAll(): Promise<AllRows>;
  /** A열 키가 같은 행이 있으면 덮어쓰고, 없으면 추가 */
  upsert(table: TableName, rows: Row[]): Promise<void>;
  /** 이미 있는 행에서 적어 준 칸만 고침 (cells: 열 번호 → 값). 행이 없으면 만들지 않고 그 키를 돌려줌 */
  patch(table: TableName, edits: RowEdit[]): Promise<string[]>;
  remove(table: TableName, key: string): Promise<void>;
}

export interface RowEdit {
  key: string;
  cells: Record<number, string | number>;
}

// ---- 로컬 ----
const LOCAL_KEY = 'pa.ledger.local.v1';

export class LocalTables implements TableBackend {
  private read(): AllRows {
    const empty: AllRows = { 내역: [], 고정지출: [], 분류규칙: [], 설정: [] };
    try {
      return { ...empty, ...JSON.parse(localStorage.getItem(LOCAL_KEY) || '{}') };
    } catch {
      return empty;
    }
  }

  async readAll() {
    return this.read();
  }

  async upsert(table: TableName, rows: Row[]) {
    const all = this.read();
    for (const row of rows) {
      const i = all[table].findIndex((r) => r[0] === row[0]);
      if (i >= 0) all[table][i] = row;
      else all[table].push(row);
    }
    localStorage.setItem(LOCAL_KEY, JSON.stringify(all));
  }

  async patch(table: TableName, edits: RowEdit[]) {
    const all = this.read();
    const missing: string[] = [];
    for (const { key, cells } of edits) {
      const row = all[table].find((r) => r[0] === key);
      if (row) for (const [c, v] of Object.entries(cells)) row[Number(c)] = v;
      else missing.push(key);
    }
    localStorage.setItem(LOCAL_KEY, JSON.stringify(all));
    return missing;
  }

  async remove(table: TableName, key: string) {
    const all = this.read();
    all[table] = all[table].filter((r) => r[0] !== key);
    localStorage.setItem(LOCAL_KEY, JSON.stringify(all));
  }

  /** 표 하나 비우기. 모든 표가 비면 저장된 것을 통째로 지웁니다 */
  clearTable(table: TableName) {
    const all = this.read();
    all[table] = [];
    if (TABLE_NAMES.some((t) => all[t].length)) localStorage.setItem(LOCAL_KEY, JSON.stringify(all));
    else localStorage.removeItem(LOCAL_KEY);
  }
}

// ---- 구글 시트 ----
const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets';
const DRIVE = 'https://www.googleapis.com/drive/v3/files';
const FILE_NAME = '개인 비서 가계부';
/** 내용을 옮기고 더는 쓰지 않는 파일 이름 앞에 붙임 */
const MERGED = '(합쳐짐)';
const lastCol = (t: TableName, extra = 0) => String.fromCharCode(64 + TABLES[t].length + extra);
/** 앱이 만든 id (고정 지출로 등록된 내역은 'fix-id-YYYY-MM') */
const ID = /^(fix-)?[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}(-\d{4}-\d{2})?$/;

/**
 * 앱: 연결할 때 찾거나 만든 가계부 파일의 id. 이후에는 이 파일만 엽니다.
 * 앱이 조용히 다른 계정으로 연결되더라도 엉뚱한 가계부에 적지 않기 위한 것입니다.
 */
const FILE_KEY = 'pa.ledger.file.v1';
export const forgetLedgerFile = () => localStorage.removeItem(FILE_KEY);

export class GoogleSheetTables implements TableBackend {
  private file: Promise<string> | null;
  /** 제목 줄이 원래와 달라진 표 (열을 옮기거나 지운 경우) */
  changedTables: TableName[] = [];

  /** 앱: 저장해 둔 파일만 열고, 찾기(search)와 만들기(create)는 사용자가 고를 때만 합니다 */
  private pinned: boolean;
  /** 앱: 이 객체가 쓰기로 한 파일. 저장된 파일이 바뀌면(계정 바꾸기) 새 파일에 섞어 적지 않고 멈춥니다 */
  private bound: string | null = null;

  constructor(fileId?: string) {
    this.file = fileId ? Promise.resolve(fileId) : null;
    this.pinned = !fileId && isApp();
  }

  /**
   * 기기마다 파일이 따로 만들어졌다면 가장 오래된 파일로 내역을 모읍니다.
   * 나머지는 지우지 않고 이름 앞에 '(합쳐짐)'만 붙입니다.
   */
  private async mergeInto(mainId: string, others: { id: string; name: string }[]) {
    const main = new GoogleSheetTables(mainId);
    for (const f of others) {
      const rows = await new GoogleSheetTables(f.id).readAll();
      for (const t of TABLE_NAMES) {
        const have = new Set(await main.keys(mainId, t));
        await main.upsert(t, rows[t].filter((r) => r[0] && !have.has(String(r[0]))));
      }
      await gapi(`${DRIVE}/${f.id}`, { method: 'PATCH', body: { name: `${MERGED} ${f.name}` } });
    }
  }

  /** drive.file 권한으로는 '이 앱이 만든 파일'만 보이므로, 사용자가 이름을 바꿔도 찾을 수 있습니다. */
  private async find(): Promise<string | null> {
    const found = await gapi(DRIVE, {
      query: {
        q: "mimeType='application/vnd.google-apps.spreadsheet' and trashed=false",
        orderBy: 'createdTime',
        fields: 'files(id,name)',
      },
    });
    const files = ((found.files ?? []) as { id: string; name: string }[]).filter((f) => !f.name.startsWith(MERGED));
    if (files.length) {
      if (files.length > 1) await this.mergeInto(files[0].id, files.slice(1));
      return files[0].id;
    }
    return null;
  }

  private async createFile(): Promise<string> {
    const created = await gapi(SHEETS, {
      method: 'POST',
      body: {
        properties: { title: FILE_NAME, locale: 'ko_KR', timeZone: 'Asia/Seoul' },
        sheets: TABLE_NAMES.map((t) => ({
          properties: { title: t, gridProperties: { frozenRowCount: 1 } },
          data: [
            {
              rowData: [
                {
                  values: TABLES[t].map((h) => ({
                    userEnteredValue: { stringValue: h },
                    userEnteredFormat: { textFormat: { bold: true } },
                  })),
                },
              ],
              // id 열은 사람이 볼 필요가 없어 숨김
              ...(TABLES[t][0] === 'id' ? { columnMetadata: [{ hiddenByUser: true }] } : {}),
            },
          ],
        })),
      },
    });
    return created.spreadsheetId;
  }

  private open(create: boolean): Promise<string> {
    const p = this.find().then((id) => {
      if (id) return id;
      if (create) return this.createFile();
      throw new LedgerMissingError();
    }).then((id) => {
      if (this.pinned) {
        localStorage.setItem(FILE_KEY, id);
        this.bound = id;
      }
      return id;
    });
    if (this.pinned) return p;
    this.file = p;
    p.catch(() => {
      if (this.file === p) this.file = null;
    });
    return p;
  }

  private async id(): Promise<string> {
    if (this.file) return this.file;
    if (!this.pinned) return this.open(true);
    await getToken();
    if (!hasLedgerScope()) throw new LedgerScopeError();
    const saved = localStorage.getItem(FILE_KEY);
    if (this.bound && this.bound !== saved) throw new AccountError();
    if (!saved) throw new LedgerMissingError();
    this.bound = saved;
    return saved;
  }

  /**
   * 읽기·쓰기 작업의 시작. 여기서 정한 파일 id를 그 작업이 끝날 때까지 씁니다.
   * 앱에서는 그 파일이 지금 계정에 있고 아직 쓰는 파일인지도 확인합니다.
   */
  private async begin(): Promise<string> {
    const id = await this.id();
    if (!this.pinned) return id;
    let f: { name: string; trashed?: boolean };
    try {
      f = await gapi(`${DRIVE}/${id}`, { query: { fields: 'name,trashed' } });
    } catch (e) {
      if (e instanceof ApiError && e.missing) throw new AccountError();
      throw e;
    }
    if (f.trashed || f.name.startsWith(MERGED)) throw new LedgerGoneError();
    return id;
  }

  /** 시트 요청. 작업 도중 저장된 파일이 바뀌었으면 보내지 않고 멈춥니다 */
  private async sheet(id: string, suffix: string, opts: Parameters<typeof gapi>[1]) {
    if (this.pinned && localStorage.getItem(FILE_KEY) !== id) throw new AccountError();
    return gapi(`${SHEETS}/${id}${suffix}`, opts);
  }

  /** 앱: 연결할 때 부릅니다. 정해 둔 파일이 있으면 그대로 두고, 없을 때만 찾습니다 */
  async connect(): Promise<void> {
    if (!localStorage.getItem(FILE_KEY)) await this.search();
  }

  /** 앱: 사용자가 '다시 찾기'를 눌렀을 때 */
  async search(): Promise<void> {
    await this.open(false);
  }

  /** 사용자가 새로 만들겠다고 확인한 뒤에만 부릅니다. 그 사이 생긴 가계부가 있으면 그것을 씁니다 */
  async create(): Promise<void> {
    await this.open(true);
  }

  async url(): Promise<string> {
    return `https://docs.google.com/spreadsheets/d/${await this.id()}/edit`;
  }

  async readAll(): Promise<AllRows> {
    const id = await this.begin();
    const res = await this.sheet(id, '/values:batchGet', {
      query: {
        ranges: TABLE_NAMES.map((t) => `'${t}'!A1:${lastCol(t, 1)}`),
        valueRenderOption: 'UNFORMATTED_VALUE',
        dateTimeRenderOption: 'SERIAL_NUMBER', // 시트의 날짜 표시 형식과 상관없이 읽기
      },
    });
    const out = Object.fromEntries(
      TABLE_NAMES.map((t, i) => [t, ((res.valueRanges[i].values ?? []) as Row[]).slice(1)]),
    ) as AllRows;
    this.changedTables = TABLE_NAMES.filter((t, i) => {
      const head = (res.valueRanges[i].values?.[0] ?? []) as Row;
      return TABLES[t].some((h, c) => head[c] !== h);
    });

    // 숨겨진 id 열 때문에 생기는 문제를 바로잡습니다
    const fix: { range: string; values: Row[] }[] = [];
    let shifted = false;
    for (const t of ['내역', '고정지출'] as const) {
      out[t].forEach((row, i) => {
        const at = `'${t}'!A${i + 2}`;
        if (ID.test(String(row[1] ?? ''))) {
          // 예전 버전이 한 칸 오른쪽(B열부터)에 저장한 행 → 제자리로
          const moved = row.slice(1);
          out[t][i] = moved;
          shifted = true;
          const full = Array.from({ length: TABLES[t].length + 1 }, (_, c) => moved[c] ?? '');
          fix.push({ range: `${at}:${lastCol(t, 1)}${i + 2}`, values: [full] });
        } else if (!row[0] && row.some((c) => c !== '')) {
          // 시트에 직접 적은 행 → 앱에서 수정·삭제할 수 있도록 id 채우기
          row[0] = crypto.randomUUID();
          fix.push({ range: at, values: [[row[0]]] });
        }
      });
    }
    if (fix.length) {
      await this.sheet(id, '/values:batchUpdate', { method: 'POST', body: { valueInputOption: 'RAW', data: fix } });
    }
    if (shifted) await this.unbold(id);
    return out;
  }

  private async keys(id: string, table: TableName): Promise<string[]> {
    const res = await this.sheet(id, `/values/${encodeURIComponent(`'${table}'!A2:A`)}`, {});
    return ((res.values ?? []) as Row[]).map((r) => String(r[0] ?? ''));
  }

  async upsert(table: TableName, rows: Row[]) {
    if (!rows.length) return;
    const id = await this.begin();
    const keys = await this.keys(id, table);
    const updates: { range: string; values: Row[] }[] = [];
    const adds: Row[] = [];
    for (const row of rows) {
      const i = keys.indexOf(String(row[0]));
      if (i >= 0) updates.push({ range: `'${table}'!A${i + 2}:${lastCol(table)}${i + 2}`, values: [row] });
      else adds.push(row);
    }
    // RAW: '='로 시작하는 글자가 수식으로 실행되지 않게 합니다
    if (updates.length) {
      await this.sheet(id, '/values:batchUpdate', { method: 'POST', body: { valueInputOption: 'RAW', data: updates } });
    }
    if (adds.length) {
      // values:append는 숨긴 A열을 건너뛰고 B열부터 적으므로, 항상 A열부터 채우는 appendCells를 씁니다
      await this.batch(id, [
        {
          appendCells: {
            sheetId: await this.sheetId(id, table),
            rows: adds.map((row) => ({
              values: row.map((v) => ({
                userEnteredValue: typeof v === 'number' ? { numberValue: v } : { stringValue: v },
              })),
            })),
            fields: 'userEnteredValue',
          },
        },
      ]);
    }
  }

  async patch(table: TableName, edits: RowEdit[]) {
    if (!edits.length) return [];
    const id = await this.begin();
    const keys = await this.keys(id, table); // 다른 기기에서 지우거나 옮겼을 수 있어 저장 직전에 행을 다시 찾습니다
    const data: { range: string; values: Row[] }[] = [];
    const missing: string[] = [];
    for (const { key, cells } of edits) {
      // 드물게 같은 id의 행이 둘 남을 수 있어(늦게 반영된 저장 등) 모두 고칩니다
      const rows = keys.flatMap((k, i) => (k === key ? [i + 2] : []));
      if (!rows.length) missing.push(key);
      for (const row of rows) {
        for (const [c, v] of Object.entries(cells)) data.push({ range: `'${table}'!${String.fromCharCode(65 + Number(c))}${row}`, values: [[v]] });
      }
    }
    if (data.length) await this.sheet(id, '/values:batchUpdate', { method: 'POST', body: { valueInputOption: 'RAW', data } });
    return missing;
  }

  private async batch(id: string, requests: unknown[]) {
    await this.sheet(id, ':batchUpdate', { method: 'POST', body: { requests } });
  }

  private async sheetId(id: string, table: TableName): Promise<number> {
    const meta = await this.sheet(id, '', { query: { fields: 'sheets.properties(sheetId,title)' } });
    const sheet = meta.sheets.find((s: any) => s.properties.title === table);
    if (!sheet) throw new Error(`구글 시트에 「${table}」 탭이 없습니다. 시트에서 Ctrl+Z로 되돌려 주세요.`);
    return sheet.properties.sheetId;
  }

  /** 제목 줄의 굵은 글씨가 내역에까지 번진 것을 되돌림 */
  private async unbold(id: string) {
    const requests = [];
    for (const t of ['내역', '고정지출'] as const) {
      requests.push({
        repeatCell: {
          range: { sheetId: await this.sheetId(id, t), startRowIndex: 1 },
          cell: { userEnteredFormat: { textFormat: { bold: false } } },
          fields: 'userEnteredFormat.textFormat.bold',
        },
      });
    }
    await this.batch(id, requests);
  }

  async remove(table: TableName, key: string) {
    const id = await this.begin();
    const rows = (await this.keys(id, table)).flatMap((k, i) => (k === key ? [i + 1] : []));
    if (!rows.length) return;
    const sheetId = await this.sheetId(id, table);
    // 아래쪽 행부터 지워야 위 행 번호가 밀리지 않습니다
    await this.batch(
      id,
      rows.reverse().map((r) => ({
        deleteDimension: { range: { sheetId, dimension: 'ROWS', startIndex: r, endIndex: r + 1 } },
      })),
    );
  }
}
