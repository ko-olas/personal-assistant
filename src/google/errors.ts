/** 구글 연결에서 생기는 오류 종류. 종류에 따라 화면이 다르게 안내합니다. */

/** 허용이 만료되었거나 취소됨 → '다시 연결' 배너 */
export class AuthError extends Error {
  constructor(message = '구글 연결이 만료되었습니다. 다시 연결해 주세요.') {
    super(message);
    this.name = 'AuthError';
  }
}

/** 인터넷 문제. 연결 만료와 구분합니다 */
export class NetworkError extends Error {
  constructor(
    /** 저장 요청을 보냈지만 응답을 못 받음 (구글에는 저장됐을 수도 있음) */
    readonly unsure = false,
    message = '인터넷에 연결하지 못했어요. 연결을 확인하고 다시 시도해 주세요.',
  ) {
    super(message);
    this.name = 'NetworkError';
  }
}

/** 연결 만료도 인터넷 문제도 아닌 로그인 문제(구글 설정, 알 수 없는 오류). 다시 시도할 수 있게 안내합니다 */
export class ConnectError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConnectError';
  }
}

/** 사용자가 구글 화면을 닫음. 오류처럼 보이지 않게 합니다 */
export class CanceledError extends Error {
  constructor() {
    super('구글 연결을 취소했어요.');
    this.name = 'CanceledError';
  }
}

/** 구글이 거절한 요청 */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** 대상이 없거나 볼 권한이 없음 (사용량 초과나 API 꺼짐은 제외) */
    readonly missing = status === 404,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** 사용량 초과(429)나 구글 서버 문제(5xx). 잠시 뒤 다시 하면 됩니다 */
export class BusyError extends ApiError {
  constructor(status: number) {
    super(
      status >= 500
        ? '구글 서버가 잠시 응답하지 못하고 있어요. 1~2분 뒤 다시 시도해 주세요.'
        : '짧은 시간에 요청이 많아 구글이 잠시 막았어요. 1~2분 뒤 다시 시도해 주세요.',
      status,
      false,
    );
    this.name = 'BusyError';
  }
}

/** 고치려는 일정이나 내역을 다른 곳에서 이미 지움. 되살리지 않고 알립니다 */
export class DeletedError extends Error {
  constructor(what: '일정' | '내역' | '고정 지출') {
    super(`다른 곳에서 이미 지운 ${what}이에요. 되살리지 않았어요.`);
    this.name = 'DeletedError';
  }
}

/** 저장 요청이 실제로 처리됐는지 알 수 없는 오류 */
export const isUnsure = (e: unknown): boolean =>
  e instanceof NetworkError ? e.unsure : e instanceof ApiError && e.status >= 500;

/** 일정 권한은 있지만 가계부(드라이브) 권한이 없음 */
export class LedgerScopeError extends Error {
  constructor() {
    super('가계부를 쓰려면 구글 드라이브 권한을 허용해 주세요.');
    this.name = 'LedgerScopeError';
  }
}

/** 이 구글 계정에서 가계부 시트를 찾지 못함 (앱에서는 자동으로 만들지 않음) */
export class LedgerMissingError extends Error {
  constructor() {
    super('이 구글 계정에서 가계부를 찾지 못했어요.');
    this.name = 'LedgerMissingError';
  }
}

/** 연결할 때 정한 캘린더나 가계부가 지금 계정에서 보이지 않음. 다른 것을 찾아 쓰지 않고 멈춥니다 */
export class AccountError extends Error {
  constructor() {
    super('다른 구글 계정으로 연결된 것 같아요. 계정을 다시 골라 주세요.');
    this.name = 'AccountError';
  }
}

/** 쓰던 가계부 파일이 휴지통에 있거나 다른 파일로 합쳐짐 */
export class LedgerGoneError extends Error {
  constructor() {
    super('쓰던 가계부가 휴지통에 있거나 다른 가계부로 합쳐졌어요. 가계부를 다시 찾아 주세요.');
    this.name = 'LedgerGoneError';
  }
}

/** 잠시 뒤 다시 하면 되거나 구글이 답하지 않은 오류. 불러올 때는 배너와 '다시 시도'로 안내합니다 */
export const isTrouble = (e: unknown): e is Error =>
  e instanceof NetworkError || e instanceof ConnectError || e instanceof ApiError;

/** 저장·삭제가 실패했을 때 보여 줄 말 */
export function failText(e: unknown, what: '저장' | '삭제' = '저장'): string {
  const head = `${what}되지 않았어요`;
  if (e instanceof NetworkError) {
    return `${head}${e.unsure ? '(확인 응답을 받지 못했어요)' : ''}. 인터넷 연결을 확인하고 다시 시도해 주세요.`;
  }
  if (e instanceof AuthError) return `${head}. 구글에 다시 연결한 뒤 시도해 주세요.`;
  return `${head}. ${e instanceof Error ? e.message : String(e)}`;
}
