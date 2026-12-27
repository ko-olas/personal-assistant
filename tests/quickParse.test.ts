import { describe, expect, it } from 'vitest';
import { parseQuick } from '../src/lib/quickParse';
import { toLocalIso } from '../src/lib/date';

const now = new Date(2026, 11, 28, 10, 20); // 2026-12-28 월요일 10:20
const p = (t: string) => {
  const r = parseQuick(t, now);
  return [r.type, r.title, toLocalIso(r.start).slice(0, r.allDay ? 10 : 16), r.end && toLocalIso(r.end).slice(11, 16)];
};

describe('빠른 입력 해석', () => {
  it.each([
    ['내일 3시 치과', 'event', '치과', '2026-12-29T15:00'],
    ['치과 내일 오전 10시 30분', 'event', '치과', '2026-12-29T10:30'],
    ['금요일 저녁 7시 반 회식', 'event', '회식', '2027-01-01T19:30'],
    ['다음주 화요일 14:00 회의', 'event', '회의', '2027-01-05T14:00'],
    ['1/5 관리비 납부', 'task', '관리비 납부', '2027-01-05'],
    ['12월 31일까지 서류 제출', 'task', '서류 제출', '2026-12-31'],
    ['우유 사기', 'task', '우유 사기', '2026-12-28'],
    ['9시 전화하기', 'event', '전화하기', '2026-12-29T09:00'], // 이미 지난 시각 → 내일
    ['30분 뒤 빨래 꺼내기', 'event', '빨래 꺼내기', '2026-12-28T10:50'],
    ['3일 뒤 택배 확인', 'task', '택배 확인', '2026-12-31'],
    ['5일 월세', 'task', '월세', '2027-01-05'],
    ['밤 12시 불꽃놀이', 'event', '불꽃놀이', '2026-12-29T00:00'],
  ])('%s', (text, type, title, start) => {
    expect(p(text).slice(0, 3)).toEqual([type, title, start]);
  });

  it('시작~끝 시간', () => {
    expect(p('내일 3시~5시 스터디')).toEqual(['event', '스터디', '2026-12-29T15:00', '17:00']);
    expect(p('내일 11시부터 1시까지 점심 모임')).toEqual(['event', '점심 모임', '2026-12-29T11:00', '13:00']);
  });

  it('날짜·시간이 아닌 말은 제목에 남긴다', () => {
    expect(p('오늘의집 가구 주문')[1]).toBe('오늘의집 가구 주문');
    expect(p('3시간 공부하기')).toEqual(['task', '3시간 공부하기', '2026-12-28', undefined]);
    expect(p('2월 30일 이상한 날')[1]).toContain('30일');
  });
});
