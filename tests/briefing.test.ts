import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

/** 가짜 캘린더 위에서 Apps Script 코드를 그대로 실행해 봅니다. */
const code = readFileSync(new URL('../scripts/아침브리핑.gs', import.meta.url), 'utf8');

class Ev {
  desc = '';
  reminders: number[] = [];
  deleted = false;
  constructor(public title: string, public s: Date, public e: Date, public allDay = false) {}
  getTitle() { return this.title; }
  getId() { return this.title; }
  getStartTime() { return this.s; }
  isAllDayEvent() { return this.allDay; }
  setTitle(t: string) { this.title = t; return this; }
  setDescription(d: string) { this.desc = d; return this; }
  removeAllReminders() { this.reminders = []; }
  addPopupReminder(m: number) { if (m < 5) throw new Error('최소 5분'); this.reminders.push(m); }
  deleteEvent() { this.deleted = true; }
}
const kst = (s: string) => new Date(`${s}+09:00`);

function run(fn: string, now: Date, list: Ev[]) {
  const cal = {
    getEvents: (a: Date, b: Date) => list.filter((e) => !e.deleted && e.s < b && e.e > a),
    createEvent: (t: string, s: Date, e: Date, o: { description: string }) => {
      const ev = new Ev(t, s, e);
      ev.desc = o.description;
      list.push(ev);
      return ev;
    },
  };
  const Utilities = {
    formatDate: (d: Date, _tz: string, f: string) => {
      const iso = new Date(d.getTime() + 9 * 3600_000).toISOString();
      return f === 'HH:mm' ? iso.slice(11, 16) : iso.slice(0, 10);
    },
  };
  class FakeDate extends Date {
    constructor(v?: string | number | Date) { super(v ?? now); }
  }
  new Function('CalendarApp', 'Utilities', 'Date', `${code}\n${fn}();`)(
    { getOwnedCalendarsByName: () => [cal] }, Utilities, FakeDate,
  );
}

it('08:00에 울리는 브리핑을 하나만 만들고, 다시 실행하면 최신으로 고친다', () => {
  const list = [
    new Ev('치과', kst('2026-12-28T15:00'), kst('2026-12-28T16:00')),
    new Ev('☐ 관리비', kst('2026-12-28T00:00'), kst('2026-12-29T00:00'), true),
    new Ev('✔ 빨래', kst('2026-12-28T00:00'), kst('2026-12-29T00:00'), true),
    new Ev('☐ 밀린 서류', kst('2026-12-20T00:00'), kst('2026-12-21T00:00'), true),
    new Ev('☀ 브리핑 일정 0 · 할 일 0', kst('2026-12-27T08:05'), kst('2026-12-27T08:10')),
  ];
  const now = kst('2026-12-28T06:30');
  run('refreshToday', now, list);
  const made = list.filter((e) => !e.deleted && e.title.startsWith('☀ 브리핑'));
  expect(made).toHaveLength(1); // 어제 것은 삭제됨
  expect(made[0].title).toBe('☀ 브리핑 일정 1 · 할 일 1 · 밀림 1 | 15:00 치과, 관리비');
  expect(made[0].s.getTime() - made[0].reminders[0] * 60_000).toBe(kst('2026-12-28T08:00').getTime());
  expect(made[0].desc).toContain('[밀린 할 일]\n☐ 밀린 서류');

  list.push(new Ev('회식', kst('2026-12-28T19:00'), kst('2026-12-28T20:00')));
  run('refreshToday', now, list);
  const again = list.filter((e) => !e.deleted && e.title.startsWith('☀ 브리핑'));
  expect(again).toHaveLength(1);
  expect(again[0].title).toContain('일정 2');
});
