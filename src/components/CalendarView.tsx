import { useCallback, useEffect, useRef } from 'react';
import FullCalendar from '@fullcalendar/react';
import dayGridPlugin from '@fullcalendar/daygrid';
import timeGridPlugin from '@fullcalendar/timegrid';
import listPlugin from '@fullcalendar/list';
import interactionPlugin from '@fullcalendar/interaction';
import koLocale from '@fullcalendar/core/locales/ko';
import type { EventInput, EventSourceFuncArg, EventChangeArg, DateSelectArg, EventClickArg } from '@fullcalendar/core';
import type { Item } from '../types';
import type { Store } from '../store';
import { colorHex, DEFAULT_EVENT_COLOR, DEFAULT_TASK_COLOR } from '../lib/colors';

interface Props {
  store: Store;
  rev: number;
  /** 탭 전환으로 다시 보일 때 크기를 새로 계산하기 위한 값 */
  view: string;
  onOpen: (item: Item) => void;
  onSelectRange: (start: Date, end: Date, allDay: boolean) => void;
  onMove: (item: Item, start: Date, end: Date, allDay: boolean) => Promise<void>;
  onError: (e: unknown) => void;
}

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

export default function CalendarView({ store, rev, view, onOpen, onSelectRange, onMove, onError }: Props) {
  const ref = useRef<FullCalendar>(null);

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
      select={(a: DateSelectArg) => {
        onSelectRange(a.start, a.end, a.allDay);
        a.view.calendar.unselect();
      }}
      eventClick={(a: EventClickArg) => onOpen(a.event.extendedProps.item)}
      eventDrop={handleChange}
      eventResize={handleChange}
    />
  );
}
