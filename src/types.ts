/** 일정(event)과 할 일(task)을 하나의 모델로 다룹니다. 둘 다 구글 캘린더 이벤트로 저장되어 갤럭시 캘린더에 표시됩니다. */
export type ItemType = 'event' | 'task';

export type Repeat = 'none' | 'daily' | 'weekly' | 'monthly' | 'yearly';

/** 반복 일정을 수정/삭제할 때의 범위 */
export type Scope = 'this' | 'series';

export interface Item {
  /** 화면에 표시되는 한 건(반복 일정이면 그 회차)의 id */
  id: string;
  /** 반복 일정의 원본 id. 반복이 아니면 undefined */
  seriesId?: string;
  type: ItemType;
  title: string;
  allDay: boolean;
  /** 종일: 'YYYY-MM-DD', 시간 지정: 'YYYY-MM-DDTHH:mm:ss' (로컬 시간) */
  start: string;
  /** 종료(배타적). 종일이면 다음 날짜 */
  end: string;
  location?: string;
  memo?: string;
  /** 시작 몇 분 전에 알릴지 (여러 개 가능, 최대 5개) */
  reminders: number[];
  /** 할 일 완료 여부 */
  done: boolean;
  /** 구글 캘린더 colorId ('1'~'11'). 없으면 기본색 */
  color?: string;
  /** 반복 일정의 회차(seriesId 있음)인데 'none'이면: 규칙을 아직 모르거나 앱이 다루지 않는 규칙 */
  repeat: Repeat;
}

export type ItemInput = Omit<Item, 'id' | 'seriesId'>;
