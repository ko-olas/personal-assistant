import { useCallback, useEffect, useRef } from 'react';
import FullCalendar from '@fullcalendar/react';
import dayGridPlugin from '@fullcalendar/daygrid';
import timeGridPlugin from '@fullcalendar/timegrid';
import listPlugin from '@fullcalendar/list';
import interactionPlugin from '@fullcalendar/interaction';
import koLocale from '@fullcalendar/core/locales/ko';
import type { EventInput, EventSourceFuncArg, EventChangeArg, DateSelectArg, EventClickArg } from '@fullcalendar/core';
import type { DateClickArg } from '@fullcalendar/interaction';
import type { Item } from '../types';
import type { Store } from '../store';
import { addDays, addMinutes } from '../lib/date';
import { colorHex, DEFAULT_EVENT_COLOR, DEFAULT_TASK_COLOR } from '../lib/colors';

interface Props {
  store: Store;
  rev: number;
  /** 탭 전환으로 다시 보일 때 크기를 새로 계산하기 위한 값 */
  view: string;
  onOpen: (item: Item) => void;
  /** 날짜나 시간 칸을 짧게 누름 */
  onDateClick: (date: Date, allDay: boolean) => void;
  /** 두 칸 이상을 끌어 선택함 */
  onSelectRange: (start: Date, end: Date, allDay: boolean) => void;
  onMove: (item: Item, start: Date, end: Date, allDay: boolean) => Promise<void>;
  onError: (e: unknown) => void;
}

/** 시간표 한 칸의 길이(분) */
const SLOT = 30;

/** 한 칸만 고른 선택인지. 이때는 FullCalendar가 dateClick도 함께 부르므로 그쪽에서만 처리합니다 */
const isOneCell = (a: DateSelectArg) => a.end <= (a.allDay ? addDays(a.start, 1) : addMinutes(a.start, SLOT));

function toEvent(item: Item): EventInput {
  const color = colorHex(item.color, item.type === 'task' ? DEFAULT_TASK_COLOR : DEFAULT_EVENT_COLOR);
  return {
    id: item.id,
    title: item.type === 'task' ? `${item.done ? '✔' : '☐'} ${item.title}` : item.title,
    start: item.start,
    end: item.end,
    allDay: item.allDay,
    backgroundColor: color,
    borderColor: color,
    classNames: [item.type === 'task' ? 'fc-task' : 'fc-ev', item.done ? 'is-done' : ''],
    extendedProps: { item },
  };
}

export default function CalendarView({ store, rev, view, onOpen, onDateClick, onSelectRange, onMove, onError }: Props) {
  const ref = useRef<FullCalendar>(null);
  const touchStart = useRef<{ x: number; y: number } | null>(null);

  // 손가락으로 민 것을 '짧게 누름'으로 오해하지 않도록 닿은 자리를 기억합니다
  useEffect(() => {
    const down = (e: TouchEvent) => {
      touchStart.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
    };
    document.addEventListener('touchstart', down, { capture: true, passive: true });
    return () => document.removeEventListener('touchstart', down, { capture: true });
  }, []);

  const fetchEvents = useCallback(
    (info: EventSourceFuncArg, ok: (e: EventInput[]) => void, fail: (e: Error) => void) => {
      store
        .list(info.start, info.end)
        .then((items) => ok(items.map(toEvent)))
        .catch((e) => {
          onError(e);
          fail(e);
        });
    },
    [store, onError],
  );

  useEffect(() => {
    ref.current?.getApi().refetchEvents();
  }, [rev]);

  useEffect(() => {
    ref.current?.getApi().updateSize();
  }, [view]);

  const handleChange = async (arg: EventChangeArg) => {
    const item: Item = arg.event.extendedProps.item;
    const start = arg.event.start!;
    const end = arg.event.end ?? new Date(start.getTime() + (arg.event.allDay ? 86_400_000 : 3_600_000));
    try {
      await onMove(item, start, end, arg.event.allDay);
    } catch {
      arg.revert();
    }
  };

  return (
    <FullCalendar
      ref={ref}
      plugins={[dayGridPlugin, timeGridPlugin, listPlugin, interactionPlugin]}
      locale={koLocale}
      initialView="dayGridMonth"
      headerToolbar={{
        left: 'prev,next today',
        center: 'title',
        right: 'dayGridMonth,timeGridWeek,timeGridDay,listWeek',
      }}
      buttonText={{ listWeek: '목록' }}
      height="100%"
      events={fetchEvents}
      selectable
      editable
      selectLongPressDelay={300}
      eventLongPressDelay={300}
      dayMaxEvents={3}
      fixedWeekCount={false}
      eventDisplay="block"
      nowIndicator
      scrollTime="08:00:00"
      eventTimeFormat={{ hour: '2-digit', minute: '2-digit', hour12: false }}
      slotDuration={{ minutes: SLOT }}
      dateClick={(a: DateClickArg) => {
        // 터치 뒤에 브라우저가 보내는 마우스 신호가 새로 열린 창에 닿지 않도록 잠깐 뒤에 엽니다
        if (a.jsEvent.type.startsWith('touch')) {
          const up = (a.jsEvent as unknown as TouchEvent).changedTouches?.[0];
          const from = touchStart.current;
          if (up && from && Math.hypot(up.clientX - from.x, up.clientY - from.y) > 10) return;
          setTimeout(() => onDateClick(a.date, a.allDay), 60);
        } else onDateClick(a.date, a.allDay);
      }}
      select={(a: DateSelectArg) => {
        a.view.calendar.unselect();
        if (!isOneCell(a)) onSelectRange(a.start, a.end, a.allDay);
      }}
      eventClick={(a: EventClickArg) => onOpen(a.event.extendedProps.item)}
      eventDrop={handleChange}
      eventResize={handleChange}
    />
  );
}
