/**
 * 폰 아침 브리핑 (Google Apps Script)
 *
 * 「개인 비서」 캘린더에 '☀ 브리핑' 항목을 하루 하나 만들어, 정한 시각에 폰 캘린더 알림으로 울리게 합니다.
 * 전날 밤에 미리 만들어 두므로 폰 동기화가 늦어도 제시간에 울리고, 새벽에 최신 내용으로 고칩니다.
 *
 * 사용법: 맨 위 두 줄을 확인하고, 함수 목록에서 setup을 골라 '실행'을 한 번 누르면 끝입니다.
 */
var CALENDAR_NAME = '개인 비서';
var BRIEFING_TIME = '08:00'; // 바꾼 뒤에는 setup을 다시 실행하세요

var PREFIX = '☀ 브리핑';
var TZ = 'Asia/Seoul';
var DAY = 24 * 60 * 60 * 1000;
var LEAD = 5; // 캘린더 알림은 최소 5분 전이라, 항목을 5분 뒤에 두고 5분 전에 울립니다

function setup() {
  ScriptApp.getProjectTriggers().forEach(function (t) { ScriptApp.deleteTrigger(t); });
  var hour = Number(BRIEFING_TIME.split(':')[0]);
  ScriptApp.newTrigger('refreshToday').timeBased().everyDays(1).atHour((hour + 22) % 24).inTimezone(TZ).create();
  ScriptApp.newTrigger('prepareTomorrow').timeBased().everyDays(1).atHour(21).inTimezone(TZ).create();
  refreshToday();
  prepareTomorrow();
}

function refreshToday() {
  var today = dayStart(new Date());
  removeOld(today);
  writeBriefing(today);
}

function prepareTomorrow() {
  writeBriefing(new Date(dayStart(new Date()).getTime() + DAY));
}

/** 한국 시간 기준 그날 0시 */
function dayStart(d) {
  return new Date(Utilities.formatDate(d, TZ, 'yyyy-MM-dd') + 'T00:00:00+09:00');
}

function getCalendar() {
  var found = CalendarApp.getOwnedCalendarsByName(CALENDAR_NAME);
  if (!found.length) throw new Error("'" + CALENDAR_NAME + "' 캘린더를 찾지 못했습니다. 이름을 확인하세요.");
  return found[0];
}

function isBriefing(e) {
  return e.getTitle().indexOf(PREFIX) === 0;
}

function writeBriefing(day) {
  var cal = getCalendar();
  var next = new Date(day.getTime() + DAY);
  var todays = cal.getEvents(day, next);
  var mine = todays.filter(isBriefing);
  var text = compose(todays, cal.getEvents(new Date(day.getTime() - 30 * DAY), day));

  if (mine.length) {
    mine[0].setTitle(text.title).setDescription(text.body);
    return;
  }
  var at = new Date(Utilities.formatDate(day, TZ, 'yyyy-MM-dd') + 'T' + BRIEFING_TIME + ':00+09:00');
  var start = new Date(at.getTime() + LEAD * 60 * 1000);
  var e = cal.createEvent(text.title, start, new Date(start.getTime() + 5 * 60 * 1000), { description: text.body });
  e.removeAllReminders();
  e.addPopupReminder(LEAD);
}

function compose(todays, past) {
  var key = function (e) { return e.getId() + '|' + e.getStartTime().getTime(); };
  var todayKeys = todays.map(key);
  var line = function (e) {
    var t = e.getTitle();
    return e.isAllDayEvent() ? t : Utilities.formatDate(e.getStartTime(), TZ, 'HH:mm') + ' ' + t;
  };
  // 할 일은 앱이 '☐ 제목'(미완료), '✔ 제목'(완료)으로 저장합니다
  var events = todays.filter(function (e) { return !isBriefing(e) && !/^[☐✔]/.test(e.getTitle()); });
  var tasks = todays.filter(function (e) { return /^☐/.test(e.getTitle()); });
  var overdue = past.filter(function (e) { return /^☐/.test(e.getTitle()) && todayKeys.indexOf(key(e)) < 0; });

  // 알림에는 제목만 보이는 경우가 많아 제목에 핵심을 담습니다
  var heads = events.map(line).concat(tasks.map(function (e) { return e.getTitle().replace(/^☐\s*/, ''); }));
  var title = PREFIX + ' 일정 ' + events.length + ' · 할 일 ' + tasks.length +
    (overdue.length ? ' · 밀림 ' + overdue.length : '') +
    (heads.length ? ' | ' + heads.slice(0, 3).join(', ') + (heads.length > 3 ? ' 외 ' + (heads.length - 3) + '건' : '') : '');

  var body = [];
  var section = function (name, list) {
    if (list.length) body.push('[' + name + ']\n' + list.map(line).join('\n'));
  };
  section('오늘 일정', events);
  section('오늘 할 일', tasks);
  section('밀린 할 일', overdue);
  return { title: title, body: body.join('\n\n') || '오늘은 등록된 일정이 없어요. 좋은 하루 보내세요!' };
}

/** 지난 브리핑은 지워서 캘린더를 깨끗하게 유지 (이 스크립트가 만든 항목만) */
function removeOld(today) {
  getCalendar().getEvents(new Date(today.getTime() - 30 * DAY), today).filter(isBriefing)
    .forEach(function (e) { e.deleteEvent(); });
}
