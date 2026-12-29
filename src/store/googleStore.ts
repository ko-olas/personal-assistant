import type { Item, ItemInput, Repeat, Scope } from '../types';
import type { Store } from './Store';
import { changedFields, checkSeriesDone, moveSeries, sortItems } from './Store';
import { checkCalendar, gfetch, getDefaultReminders, type GEvent } from '../google/api';
import { AccountError, ApiError, DeletedError, isUnsure } from '../google/errors';
import { isApp } from '../lib/platform';
import { parseLocal, TIME_ZONE, toLocalIso } from '../lib/date';

/**
 * 구글 캘린더(전용 캘린더 1개)를 저장소로 사용.
 * 갤럭시 기본 캘린더가 구글 계정을 동기화하므로 여기 저장한 일정·할 일과 알림이 폰에 그대로 나타납니다.
 */

/** 폰 아침 브리핑(scripts/아침브리핑.gs)이 만드는 항목. 앱 화면에는 표시하지 않습니다. */
const BRIEFING_PREFIX = '☀ 브리핑';

const TASK_PREFIX = /^(☐|✔)\s*/;

const summary = (i: Pick<ItemInput, 'type' | 'title' | 'done'>) => (i.type === 'task' ? `${i.done ? '✔' : '☐'} ${i.title}` : i.title);
const reminderField = (minutes: number[]) => ({
  useDefault: false,
  overrides: [...new Set(minutes)].slice(0, 5).map((m) => ({ method: 'popup', minutes: m })),
});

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
    summary: summary(i),
    description: i.memo ?? '',
    location: i.location ?? '',
    start: timeField(i.start, i.allDay),
    end: timeField(i.end, i.allDay),
    reminders: reminderField(i.reminders),
    colorId: i.color ?? null,
    extendedProperties: { private: { paType: i.type, paDone: i.done ? '1' : '0' } },
  };
}

function rrule(repeat: Repeat): string[] {
  return repeat === 'none' ? [] : [`RRULE:FREQ=${repeat.toUpperCase()}`];
}

const compact = (s: string) => s.replace(/[-:]/g, '');

/** 반복에서 빼는 회차(지우거나 따로 고친 회차). 날짜 형식이 원본 시작과 같아야 구글이 알아봅니다 */
function exdateLine(starts: string[], allDay: boolean): string[] {
  if (!starts.length) return [];
  return [`EXDATE;${allDay ? 'VALUE=DATE' : `TZID=${TIME_ZONE}`}:${starts.map(compact).join(',')}`];
}

/** 구글에 저장된 EXDATE 줄에서 회차 시작값 읽기. 다른 시간대로 적힌 것은 null */
function readExdates(line: string): string[] | null {
  const m = line.match(/^EXDATE(;[^:]*)?:(.+)$/);
  if (!m) return null;
  const tz = m[1]?.match(/TZID=([^;]+)/)?.[1];
  if (tz && tz !== TIME_ZONE) return null;
  return m[2].split(',').map((v) => {
    const [, y, mo, d, h, mi, s, z] = v.match(/^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)(Z)?)?$/) ?? [];
    if (!h) return `${y}-${mo}-${d}`;
    const iso = `${y}-${mo}-${d}T${h}:${mi}:${s}`;
    return z ? toLocalIso(new Date(`${iso}Z`)) : iso;
  });
}

/** 구글에 저장된 제목에서 종류·완료·제목 읽기 */
function readTitle(ev: GEvent): Pick<Item, 'type' | 'title' | 'done'> {
  const priv = ev.extendedProperties?.private ?? {};
  const type = priv.paType === 'task' ? 'task' : 'event';
  const title: string = ev.summary ?? '(제목 없음)';
  return { type, done: priv.paDone === '1', title: type === 'task' ? title.replace(TASK_PREFIX, '') : title };
}

/** 바뀐 필드만 담은 본문. 제목 앞의 ☐/✔는 지금 구글에 있는 제목과 완료 여부(latest)를 바탕으로 붙입니다 */
function toPatch(c: Partial<ItemInput>, latest?: GEvent): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if ('memo' in c) body.description = c.memo ?? '';
  if ('location' in c) body.location = c.location ?? '';
  if ('color' in c) body.colorId = c.color ?? null;
  if (c.reminders) body.reminders = reminderField(c.reminders);
  if (c.start && c.end) {
    body.start = timeField(c.start, !!c.allDay);
    body.end = timeField(c.end, !!c.allDay);
  }
  if (c.title !== undefined || c.done !== undefined || c.type !== undefined) {
    const now = latest && readTitle(latest);
    const v = {
      type: c.type ?? now?.type ?? 'event',
      title: c.title ?? now?.title ?? '',
      done: c.done ?? now?.done ?? false,
    };
    body.summary = summary(v);
    if (now) body.extendedProperties = { private: { paType: v.type, paDone: v.done ? '1' : '0' } };
  }
  return body;
}

const DATED_REPEAT = '끝나는 날이나 추가 날짜를 따로 정한 반복이라 이렇게 옮기면 회차가 달라질 수 있어 저장하지 않았어요. 구글 캘린더에서 바꿔 주세요.';

/** 시작 날짜·시각을 옮겨도 안전한 규칙인지. 아니면 오류 */
function checkMovable(rec: string[], item: Item, next: ItemInput): void {
  if (rec.some((l) => /^(RDATE|EXRULE)/.test(l) || (l.startsWith('EXDATE') && !readExdates(l)))) throw new Error(DATED_REPEAT);
  const until = rec.find((l) => l.startsWith('RRULE:'))?.match(/UNTIL=(\d{8})(?:T(\d{6})(Z)?)?/);
  if (!until) return;
  if (item.allDay !== next.allDay || item.start.slice(0, 10) !== next.start.slice(0, 10)) throw new Error(DATED_REPEAT);
  if (next.allDay || !until[2]) return;
  // 시각을 옮기다 마지막 회차가 끝나는 시각을 넘나들면 회차가 하나 사라지거나 생깁니다
  const [, d, t, z] = until;
  const iso = `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}T${t.slice(0, 2)}:${t.slice(2, 4)}:${t.slice(4)}`;
  const end = (z ? toLocalIso(new Date(`${iso}Z`)) : iso).slice(11);
  if (item.start.slice(11) <= end !== next.start.slice(11) <= end) throw new Error(DATED_REPEAT);
}

export class GoogleStore implements Store {
  readonly kind = 'google' as const;
  private seriesRepeat = new Map<string, Repeat>();
  private wrongAccount = false;
  private defaults: number[] | null = null;
  /** 저장에 실패한 새 항목의 id. 같은 내용을 다시 저장하면 같은 id를 써서 두 개가 되지 않게 합니다 */
  private failed = new Map<string, string>();
  /** 저장에 실패한 '반복 전체' 수정의 원본. 다시 저장할 때 두 번 옮겨지지 않게 합니다 */
  private failedMasters = new Map<string, GEvent>();

  constructor(private calendarId: string) {}

  private path(id = ''): string {
    return `/calendars/${encodeURIComponent(this.calendarId)}/events${id ? `/${encodeURIComponent(id)}` : ''}`;
  }

  /**
   * 앱: 캘린더가 지금 계정에 없으면 AccountError를 내고, 이후 읽기·저장도 멈춥니다.
   * (항목 하나만 없는 404와 구분하려고 캘린더를 따로 확인합니다)
   */
  private async guard<T>(fn: () => Promise<T>): Promise<T> {
    if (this.wrongAccount) throw new AccountError();
    try {
      return await fn();
    } catch (e) {
      if (isApp() && e instanceof ApiError && e.missing) {
        await checkCalendar(this.calendarId).catch((x) => {
          if (x instanceof AccountError) this.wrongAccount = true;
          throw x;
        });
      }
      throw e;
    }
  }

  private fetch(path: string, opts?: Parameters<typeof gfetch>[1]): Promise<GEvent> {
    return this.guard(() => gfetch(path, opts));
  }

  private toItem(ev: GEvent): Item {
    const allDay = !!ev.start.date;
    const t = (x: any) => (allDay ? x.date : toLocalIso(new Date(x.dateTime)));
    const reminders: number[] = ev.reminders?.useDefault
      ? (this.defaults ?? [])
      : (ev.reminders?.overrides ?? []).map((r: any) => r.minutes);
    return {
      id: ev.id,
      seriesId: ev.recurringEventId,
      ...readTitle(ev),
      allDay,
      start: t(ev.start),
      end: t(ev.end),
      location: ev.location || undefined,
      memo: ev.description || undefined,
      reminders,
      color: ev.colorId || undefined,
      repeat: ev.recurringEventId ? (this.seriesRepeat.get(ev.recurringEventId) ?? 'none') : 'none',
    };
  }

  async list(from: Date, to: Date): Promise<Item[]> {
    if (this.defaults === null) this.defaults = await this.guard(() => getDefaultReminders(this.calendarId));
    const events: GEvent[] = [];
    let pageToken: string | undefined;
    do {
      const page = await this.fetch(this.path(), {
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
          const master = await this.fetch(this.path(id));
          this.seriesRepeat.set(id, repeatFromRecurrence(master.recurrence));
        } catch {
          /* 기억하지 않고 다음에 다시 읽습니다. 'none'으로 기억하면 반복이 없는 일정으로 오해합니다 */
        }
      }),
    );

    return sortItems(events.filter((e) => e.status !== 'cancelled' && !e.summary?.startsWith(BRIEFING_PREFIX)).map((e) => this.toItem(e)));
  }

  /**
   * 기기에만 있던 항목을 옮기기. eventId는 항목마다 정해진 값(구글 규칙상 0-9, a-v 글자만 가능)입니다.
   * 이미 있으면(409) 전에 옮긴 것이므로, 그 뒤 구글에서 고치거나 지운 것을 건드리지 않습니다.
   */
  async importItem(input: ItemInput, eventId: string, exdates: string[] = []): Promise<void> {
    // 시각이 원본 시작과 같은 것만 실제로 빠진 회차입니다
    const time = (x: string) => (x.includes('T') ? toLocalIso(parseLocal(x)).slice(10) : '');
    const skip = exdates.filter((x) => time(x) === time(input.start));
    const recurrence = input.repeat === 'none' ? [] : [...rrule(input.repeat), ...exdateLine(skip, input.allDay)];
    try {
      await this.fetch(this.path(), { method: 'POST', body: { ...toBody(input), recurrence, id: eventId } });
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 409)) throw e;
    }
  }

  async create(input: ItemInput): Promise<void> {
    const key = JSON.stringify(input);
    const id = this.failed.get(key) ?? crypto.randomUUID().replaceAll('-', '');
    const body = { ...toBody(input), recurrence: rrule(input.repeat) };
    this.failed.set(key, id);
    try {
      await this.fetch(this.path(), { method: 'POST', body: { ...body, id } });
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 409)) throw e;
      // 앞선 시도가 사실은 저장되어 있던 경우
      await this.fetch(this.path(id), { method: 'PATCH', body: { ...body, status: 'confirmed' } });
    }
    this.failed.delete(key);
  }

  /** 최신 내용 읽기. 다른 곳에서 지웠으면 DeletedError */
  private async latest(id: string): Promise<GEvent> {
    return this.alive(this.fetch(this.path(id)));
  }

  /** 지운 일정을 고치면 구글은 오류 대신 '취소됨' 상태를 돌려주므로 확인합니다 */
  private async patch(id: string, body: unknown): Promise<void> {
    await this.alive(this.fetch(this.path(id), { method: 'PATCH', body }));
  }

  private async alive(request: Promise<GEvent>): Promise<GEvent> {
    const ev = await request.catch((e) => {
      throw e instanceof ApiError && e.status === 404 ? new DeletedError('일정') : e;
    });
    if (!ev || ev.status === 'cancelled') throw new DeletedError('일정');
    return ev;
  }

  async update(item: Item, next: ItemInput, scope: Scope): Promise<void> {
    const changed = changedFields(item, next);
    if (!Object.keys(changed).length) return;
    if (item.seriesId && scope === 'series') return this.updateSeries(item, item.seriesId, next, changed);

    // 제목 칸에는 완료 표시도 함께 있어, 최신 내용을 읽고 바꾼 쪽만 고칩니다 (읽지 않으면 제목을 빈칸으로 덮을 수 있음)
    const named = changed.title !== undefined || changed.done !== undefined || changed.type !== undefined;
    // 반복은 바꾼 경우에만 보냅니다. 회차 하나에는 반복을 정할 수 없습니다
    const repeat = item.seriesId ? undefined : changed.repeat;
    const latest = named || repeat ? await this.latest(item.id) : undefined;
    const body = toPatch(changed, latest);
    if (repeat) {
      body.recurrence = rrule(repeat);
      // 반복에는 시간대가 필요합니다. 시각을 바꾸지 않았으면 구글에 있는 시각을 그대로 씁니다
      const zoned = (t: any) => (t?.dateTime ? { ...t, timeZone: t.timeZone ?? TIME_ZONE } : t);
      if (!body.start && latest?.start) Object.assign(body, { start: zoned(latest.start), end: zoned(latest.end) });
    }
    if (Object.keys(body).length) await this.patch(item.id, body);
  }

  /** 반복 전체: 원본에서 바뀐 것만 고칩니다. 완료 표시는 원본에 보내지 않습니다 (앞으로의 회차가 모두 완료됨) */
  private async updateSeries(item: Item, seriesId: string, next: ItemInput, changed: Partial<ItemInput>): Promise<void> {
    checkSeriesDone(changed);
    const { done, ...rest } = changed;
    if (Object.keys(rest).length) {
      const master = this.failedMasters.get(item.id) ?? (await this.latest(seriesId));
      const old: string[] = master.recurrence ?? [];
      const repeat = repeatFromRecurrence(old);
      const allDay = !!master.start?.date;
      const start = allDay ? master.start.date : toLocalIso(new Date(master.start.dateTime));
      let rules = old;
      if (rest.start !== undefined) {
        if (item.start !== next.start || item.allDay !== next.allDay) checkMovable(old, item, next);
        const moved = moveSeries({
          start, allDay, repeat, complex: old.some((l) => /[:;]BY[A-Z]+=/.test(l)),
          exdates: old.flatMap((l) => readExdates(l) ?? []),
        }, item, next);
        rest.start = moved.start;
        rest.end = moved.end;
        if (moved.start !== start) {
          rules = [...old.filter((l) => !l.startsWith('EXDATE')), ...exdateLine(moved.exdates, next.allDay)];
        }
      }
      const body = toPatch(rest, master);
      if (rest.repeat !== undefined && rest.repeat !== repeat) {
        const kept = rest.repeat === 'none' ? [] : rules.filter((l) => l.startsWith('EXDATE'));
        body.recurrence = [...rrule(rest.repeat), ...kept];
      } else if (rules !== old && old.some((l) => l.startsWith('EXDATE'))) {
        body.recurrence = rules; // 규칙은 그대로, 빼 둔 회차만 함께 옮김
      }
      this.seriesRepeat.delete(seriesId);
      this.failedMasters.delete(item.id);
      try {
        if (Object.keys(body).length) await this.patch(seriesId, body);
      } catch (e) {
        if (isUnsure(e)) this.failedMasters.set(item.id, master);
        throw e;
      }
    }
    if (done !== undefined) await this.update(item, { ...item, done }, 'this');
  }

  async remove(item: Item, scope: Scope): Promise<void> {
    const id = item.seriesId && scope === 'series' ? item.seriesId : item.id;
    await this.fetch(this.path(id), { method: 'DELETE' });
  }
}
