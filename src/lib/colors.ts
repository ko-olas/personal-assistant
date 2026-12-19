/** 구글 캘린더 이벤트 색상(colorId)과 동일한 팔레트 */
export const COLORS: { id: string; name: string; hex: string }[] = [
  { id: '9', name: '블루베리', hex: '#3f51b5' },
  { id: '7', name: '공작', hex: '#039be5' },
  { id: '2', name: '세이지', hex: '#33b679' },
  { id: '10', name: '바질', hex: '#0b8043' },
  { id: '5', name: '바나나', hex: '#f6bf26' },
  { id: '6', name: '귤', hex: '#f4511e' },
  { id: '11', name: '토마토', hex: '#d50000' },
  { id: '4', name: '플라밍고', hex: '#e67c73' },
  { id: '3', name: '포도', hex: '#8e24aa' },
  { id: '1', name: '라벤더', hex: '#7986cb' },
  { id: '8', name: '흑연', hex: '#616161' },
];

export const DEFAULT_EVENT_COLOR = '#3f51b5';
export const DEFAULT_TASK_COLOR = '#0b8043';

export function colorHex(id: string | undefined, fallback: string): string {
  return COLORS.find((c) => c.id === id)?.hex ?? fallback;
}
