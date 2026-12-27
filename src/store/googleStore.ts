import type { Item, ItemInput, Repeat, Scope } from '../types';
import type { Store } from './Store';
import { shiftSeries, sortItems } from './Store';
import { gfetch, getDefaultReminders, type GEvent } from '../google/api';
import { TIME_ZONE, toLocalIso } from '../lib/date';

/**
 * 구글 캘린더(전용 캘린더 1개)를 저장소로 사용.
 * 갤럭시 기본 캘린더가 구글 계정을 동기화하므로 여기 저장한 일정·할 일과 알림이 폰에 그대로 나타납니다.
 */

/** 폰 아침 브리핑(scripts/아침브리핑.gs)이 만드는 항목. 앱 화면에는 표시하지 않습니다. */
const BRIEFING_PREFIX = '☀ 브리핑';

const TASK_PREFIX = /^(☐|✔)\s*/;

const FREQ_OF: Record<string, Repeat> = { DAILY: 'daily', WEEKLY: 'weekly', MONTHLY: 'monthly', YEARLY: 'yearly' };

function repeatFromRecurrence(rec: string[] | undefined): Repeat {
  const rule = rec?.find((r) => r.startsWith('RRULE:'));
  const m = rule?.match(/FREQ=(\w+)/);
  return (m && FREQ_OF[m[1]]) || 'none';
}

function timeField(value: string, allDay: boolean) {
  // 종일↔시간 지정이 바뀔 수 있으므로 반대쪽 필드는 null로 비웁니다.
  return allDay
    ? { date: value, dateTime: null, timeZone: null }
    : { dateTime: value, timeZone: TIME_ZONE, date: null };
}

function toBody(i: ItemInput) {
  return {
    summary: i.type === 'task' ? `${i.done ? '✔' : '☐'} ${i.title}` : i.title,
    description: i.memo ?? '',
    location: i.location ?? '',
    start: timeField(i.start, i.allDay),
    end: timeField(i.end, i.allDay),
    reminders: {
      useDefault: false,
      overrides: [...new Set(i.reminders)].slice(0, 5).map((minutes) => ({ method: 'popup', minutes })),
    },
    colorId: i.color ?? null,
    extendedProperties: { private: { paType: i.type, paDone: i.done ? '1' : '0' } },
  };
}

function rrule(repeat: Repeat): string[] {
  return repeat === 'none' ? [] : [`RRULE:FREQ=${repeat.toUpperCase()}`];
}

export class GoogleStore implements Store {
  readonly kind = 'google' as const;
  private seriesRepeat = new Map<string, Repeat>();
  private defaults: number[] | null = null;

  constructor(private calendarId: string) {}

  private path(id = ''): string {
    return `/calendars/${encodeURIComponent(this.calendarId)}/events${id ? `/${encodeURIComponent(id)}` : ''}`;
  }

  private toItem(ev: GEvent): Item {
    const priv = ev.extendedProperties?.private ?? {};
    const type = priv.paType === 'task' ? 'task' : 'event';
    const allDay = !!ev.start.date;
    const t = (x: any) => (allDay ? x.date : toLocalIso(new Date(x.dateTime)));
    const reminders: number[] = ev.reminders?.useDefault
      ? (this.defaults ?? [])
      : (ev.reminders?.overrides ?? []).map((r: any) => r.minutes);
    const title: string = ev.summary ?? '(제목 없음)';
    return {
      id: ev.id,
      seriesId: ev.recurringEventId,
      type,
      title: type === 'task' ? title.replace(TASK_PREFIX, '') : title,
      allDay,
      start: t(ev.start),
      end: t(ev.end),
      location: ev.location || undefined,
      memo: ev.description || undefined,
      reminders,
      done: priv.paDone === '1',
      color: ev.colorId || undefined,
      repeat: ev.recurringEventId ? (this.seriesRepeat.get(ev.recurringEventId) ?? 'none') : 'none',
    };
  }

  async list(from: Date, to: Date): Promise<Item[]> {
    if (this.defaults === null) this.defaults = await getDefaultReminders(this.calendarId);
    const events: GEvent[] = [];
    let pageToken: string | undefined;
    do {
      const page = await gfetch(this.path(), {
        query: {
          timeMin: from.toISOString(),
          timeMax: to.toISOString(),
          singleEvents: 'true',
          maxResults: '2500',
          pageToken,
        },
      });
      events.push(...(page.items ?? []));
      pageToken = page.nextPageToken;
    } while (pageToken);

    // 반복 원본의 규칙(매일/매주…)을 알아오기 (한 번만)
    const unknown = [...new Set(events.map((e) => e.recurringEventId).filter(Boolean))].filter(
      (id) => !this.seriesRepeat.has(id),
    );
    await Promise.all(
      unknown.map(async (id) => {
        try {
          const master = await gfetch(this.path(id));
          this.seriesRepeat.set(id, repeatFromRecurrence(master.recurrence));
        } catch {
          this.seriesRepeat.set(id, 'none');
        }
      }),
    );

    return sortItems(events.filter((e) => e.status !== 'cancelled' && !e.summary?.startsWith(BRIEFING_PREFIX)).map((e) => this.toItem(e)));
  }

  async create(input: ItemInput): Promise<void> {
    await gfetch(this.path(), { method: 'POST', body: { ...toBody(input), recurrence: rrule(input.repeat) } });
  }

  async update(item: Item, next: ItemInput, scope: Scope): Promise<void> {
    if (!item.seriesId) {
      await gfetch(this.path(item.id), { method: 'PATCH', body: { ...toBody(next), recurrence: rrule(next.repeat) } });
      return;
    }
    if (scope === 'this') {
      await gfetch(this.path(item.id), { method: 'PATCH', body: toBody(next) });
      return;
    }
    // 반복 전체: 원본을 이 회차가 움직인 만큼 이동
    const master = await gfetch(this.path(item.seriesId));
    const masterStart = master.start.date ?? toLocalIso(new Date(master.start.dateTime));
    const { start, end } = shiftSeries(masterStart, item, next);
    const body: Record<string, unknown> = { ...toBody({ ...next, start, end }) };
    const oldRepeat = repeatFromRecurrence(master.recurrence);
    if (next.repeat !== oldRepeat) body.recurrence = rrule(next.repeat); // 바뀐 경우만 교체 (기존 세부 규칙 보존)
    this.seriesRepeat.delete(item.seriesId);
    await gfetch(this.path(item.seriesId), { method: 'PATCH', body });
  }

  async remove(item: Item, scope: Scope): Promise<void> {
    const id = item.seriesId && scope === 'series' ? item.seriesId : item.id;
    await gfetch(this.path(id), { method: 'DELETE' });
  }
}
