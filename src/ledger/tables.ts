import { gapi } from '../google/api';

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
  remove(table: TableName, key: string): Promise<void>;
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

  async remove(table: TableName, key: string) {
    const all = this.read();
    all[table] = all[table].filter((r) => r[0] !== key);
    localStorage.setItem(LOCAL_KEY, JSON.stringify(all));
  }

  clearAll() {
    localStorage.removeItem(LOCAL_KEY);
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

export class GoogleSheetTables implements TableBackend {
  private file: Promise<string> | null;
  /** 제목 줄이 원래와 달라진 표 (열을 옮기거나 지운 경우) */
  changedTables: TableName[] = [];

  constructor(fileId?: string) {
    this.file = fileId ? Promise.resolve(fileId) : null;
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
        const have = new Set(await main.keys(t));
        await main.upsert(t, rows[t].filter((r) => r[0] && !have.has(String(r[0]))));
      }
      await gapi(`${DRIVE}/${f.id}`, { method: 'PATCH', body: { name: `${MERGED} ${f.name}` } });
    }
  }

  /** drive.file 권한으로는 '이 앱이 만든 파일'만 보이므로, 사용자가 이름을 바꿔도 찾을 수 있습니다. */
  private async findOrCreate(): Promise<string> {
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

  private id(): Promise<string> {
    this.file ??= this.findOrCreate().catch((e) => {
      this.file = null;
      throw e;
    });
    return this.file;
  }

  async url(): Promise<string> {
    return `https://docs.google.com/spreadsheets/d/${await this.id()}/edit`;
  }

  private async values(suffix: string, opts: Parameters<typeof gapi>[1]) {
    return gapi(`${SHEETS}/${await this.id()}/values${suffix}`, opts);
  }

  async readAll(): Promise<AllRows> {
    const res = await this.values(':batchGet', {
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
      await this.values(':batchUpdate', { method: 'POST', body: { valueInputOption: 'RAW', data: fix } });
    }
    if (shifted) await this.unbold();
    return out;
  }

  private async keys(table: TableName): Promise<string[]> {
    const res = await this.values(`/${encodeURIComponent(`'${table}'!A2:A`)}`, {});
    return ((res.values ?? []) as Row[]).map((r) => String(r[0] ?? ''));
  }

  async upsert(table: TableName, rows: Row[]) {
    if (!rows.length) return;
    const keys = await this.keys(table);
    const updates: { range: string; values: Row[] }[] = [];
    const adds: Row[] = [];
    for (const row of rows) {
      const i = keys.indexOf(String(row[0]));
      if (i >= 0) updates.push({ range: `'${table}'!A${i + 2}:${lastCol(table)}${i + 2}`, values: [row] });
      else adds.push(row);
    }
    // RAW: '='로 시작하는 글자가 수식으로 실행되지 않게 합니다
    if (updates.length) {
      await this.values(':batchUpdate', { method: 'POST', body: { valueInputOption: 'RAW', data: updates } });
    }
    if (adds.length) {
      // values:append는 숨긴 A열을 건너뛰고 B열부터 적으므로, 항상 A열부터 채우는 appendCells를 씁니다
      await this.batch([
        {
          appendCells: {
            sheetId: await this.sheetId(table),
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

  private async batch(requests: unknown[]) {
    await gapi(`${SHEETS}/${await this.id()}:batchUpdate`, { method: 'POST', body: { requests } });
  }

  private async sheetId(table: TableName): Promise<number> {
    const meta = await gapi(`${SHEETS}/${await this.id()}`, { query: { fields: 'sheets.properties(sheetId,title)' } });
    const sheet = meta.sheets.find((s: any) => s.properties.title === table);
    if (!sheet) throw new Error(`구글 시트에 「${table}」 탭이 없습니다. 시트에서 Ctrl+Z로 되돌려 주세요.`);
    return sheet.properties.sheetId;
  }

  /** 제목 줄의 굵은 글씨가 내역에까지 번진 것을 되돌림 */
  private async unbold() {
    const requests = [];
    for (const t of ['내역', '고정지출'] as const) {
      requests.push({
        repeatCell: {
          range: { sheetId: await this.sheetId(t), startRowIndex: 1 },
          cell: { userEnteredFormat: { textFormat: { bold: false } } },
          fields: 'userEnteredFormat.textFormat.bold',
        },
      });
    }
    await this.batch(requests);
  }

  async remove(table: TableName, key: string) {
    const rows = (await this.keys(table)).flatMap((k, i) => (k === key ? [i + 1] : []));
    if (!rows.length) return;
    const sheetId = await this.sheetId(table);
    // 아래쪽 행부터 지워야 위 행 번호가 밀리지 않습니다
    await this.batch(
      rows.reverse().map((r) => ({
        deleteDimension: { range: { sheetId, dimension: 'ROWS', startIndex: r, endIndex: r + 1 } },
      })),
    );
  }
}
