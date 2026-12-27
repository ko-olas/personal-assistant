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
const lastCol = (t: TableName) => String.fromCharCode(64 + TABLES[t].length);

export class GoogleSheetTables implements TableBackend {
  private file: Promise<string> | null = null;

  /** drive.file 권한으로는 '이 앱이 만든 파일'만 보이므로, 사용자가 이름을 바꿔도 찾을 수 있습니다. */
  private async findOrCreate(): Promise<string> {
    const found = await gapi(DRIVE, {
      query: {
        q: "mimeType='application/vnd.google-apps.spreadsheet' and trashed=false",
        orderBy: 'createdTime',
        fields: 'files(id)',
      },
    });
    if (found.files?.length) return found.files[0].id;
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
        ranges: TABLE_NAMES.map((t) => `'${t}'!A2:${lastCol(t)}`),
        valueRenderOption: 'UNFORMATTED_VALUE',
        dateTimeRenderOption: 'SERIAL_NUMBER', // 시트의 날짜 표시 형식과 상관없이 읽기
      },
    });
    const out = Object.fromEntries(
      TABLE_NAMES.map((t, i) => [t, (res.valueRanges[i].values ?? []) as Row[]]),
    ) as AllRows;

    // 시트에 직접 적은 행은 숨겨진 id가 비어 있으므로 채워 줍니다 (앱에서 수정·삭제할 수 있도록)
    const fill: { range: string; values: Row[] }[] = [];
    for (const t of ['내역', '고정지출'] as const) {
      out[t].forEach((row, i) => {
        if (!row[0] && row.some((c) => c !== '')) {
          row[0] = crypto.randomUUID();
          fill.push({ range: `'${t}'!A${i + 2}`, values: [[row[0]]] });
        }
      });
    }
    if (fill.length) {
      await this.values(':batchUpdate', { method: 'POST', body: { valueInputOption: 'RAW', data: fill } });
    }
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
      await this.values(`/${encodeURIComponent(`'${table}'!A1:${lastCol(table)}1`)}:append`, {
        method: 'POST',
        query: { valueInputOption: 'RAW', insertDataOption: 'INSERT_ROWS' },
        body: { values: adds },
      });
    }
  }

  async remove(table: TableName, key: string) {
    const rows = (await this.keys(table)).flatMap((k, i) => (k === key ? [i + 1] : []));
    if (!rows.length) return;
    const id = await this.id();
    const meta = await gapi(`${SHEETS}/${id}`, { query: { fields: 'sheets.properties(sheetId,title)' } });
    const sheetId = meta.sheets.find((s: any) => s.properties.title === table).properties.sheetId;
    await gapi(`${SHEETS}/${id}:batchUpdate`, {
      method: 'POST',
      body: {
        // 아래쪽 행부터 지워야 위 행 번호가 밀리지 않습니다
        requests: rows.reverse().map((r) => ({
          deleteDimension: { range: { sheetId, dimension: 'ROWS', startIndex: r, endIndex: r + 1 } },
        })),
      },
    });
  }
}
