# 개인 일정 비서

업무와 분리된 **개인 일정·할 일 관리 웹앱(PWA)**. 구글 캘린더의 전용 캘린더(「개인 비서」)에 저장해 갤럭시 캘린더와 자동 동기화됩니다.

## 실행

- **인터넷 주소(PC·휴대폰 공통): <https://ko-olas.github.io/personal-assistant/>**
  - `main` 브랜치에 올리면 GitHub Actions가 자동으로 빌드·배포합니다 (`.github/workflows/deploy.yml`).
  - 저장소 변수 `GOOGLE_CLIENT_ID`가 있으면 새 기기에서 클라이언트 ID 입력이 필요 없습니다.
- 개발용 로컬 실행: `실행.bat` 더블클릭 → 브라우저에서 <http://localhost:5173> 이 열립니다.
- 처음에는 **로컬 모드**(이 PC 브라우저에만 저장)로 바로 쓸 수 있습니다.
- 구글 연결: [docs/구글-연결-가이드.md](docs/구글-연결-가이드.md)
- 안드로이드 앱: [설치](docs/앱-설치-가이드.md) · [구글 설정](docs/앱-구글설정-가이드.md) · [서명 열쇠](docs/앱-서명열쇠-가이드.md) · [2단계 설계](docs/2단계-앱-구글로그인-설계.md)
- 가계부·폰 아침 브리핑: [docs/가계부-브리핑-설정-가이드.md](docs/가계부-브리핑-설정-가이드.md)

## 현재 기능 (v0.2)

| 영역 | 내용 |
|---|---|
| 캘린더 | 월/주/일/목록 보기, 날짜 클릭·드래그로 일정 추가, 끌어서 이동·길이 조절, 토/일 색 구분 |
| 일정·할 일 | 종일/시간 지정, 반복(매일·매주·매월·매년, 회차만/전체 수정), 장소, 메모, 색상(구글 색상과 동일), 알림 최대 5개 |
| 빠른 추가 | "내일 3시 치과", "금요일 관리비 납부"처럼 한 줄로 일정·할 일 추가 |
| 할 일 | 완료 체크, 밀린 할 일, 다가오는 7일, 시간 없는 할 일은 전날 21시 기본 알림 |
| 가계부 | 항목·금액만 쓰면 자동 분류(고치면 학습), 분류별 차트, 월 예산, 고정 지출 자동 등록. 구글 시트에 저장 |
| 폰 아침 브리핑 | Apps Script가 매일 캘린더에 브리핑 항목을 만들어 폰 알림으로 울림 |
| 오늘 브리핑 | 사이드바에 오늘 일정·남은 할 일 요약 |
| PC 알림 | 앱이 열려 있으면 알림 시각에 바탕화면 알림 + 매일 정해진 시각 아침 브리핑 알림 |
| 휴대폰 | 구글 캘린더 → 갤럭시 캘린더 동기화, 알림도 폰 캘린더가 울림 |
| 기타 | PWA 설치, 휴대폰 화면 대응, JSON 내보내기 |

## 구조 (기능 추가 시 참고)

```
src/
  types.ts              Item(일정/할 일) 데이터 모델
  settings.ts           설정 (localStorage 저장)
  store/                저장소 — Store 인터페이스만 구현하면 저장 방식 교체 가능
    Store.ts            공통 인터페이스
    localStore.ts       로컬 모드 (반복은 rrule로 펼침)
    googleStore.ts      구글 캘린더 모드 (할 일 = extendedProperties.private.paType='task')
  google/               구글 로그인(GIS 토큰) + Calendar API 호출
  notify/notifier.ts    PC 알림·아침 브리핑 스케줄러
  ledger/               가계부 — classify(자동 분류 낱말), tables(로컬/구글 시트), ledger(규칙)
  components/           화면 (CalendarView, Sidebar, QuickAdd, LedgerView, ItemEditor, SettingsDialog)
  lib/                  날짜·색상·기본값·한 줄 입력 해석(quickParse)
android/                안드로이드 앱 껍데기 (Capacitor). 화면은 src/를 그대로 사용, 앱 전용 처리는 src/lib/platform.ts
scripts/아침브리핑.gs    구글 Apps Script에 붙여넣어 쓰는 폰 브리핑
tests/                  자동 테스트
```

- 새 화면 기능 → `components/`에 컴포넌트 추가 후 `App.tsx`에 배치
- 새 데이터 필드 → `types.ts`의 `Item`에 추가, 구글 저장 시 `googleStore.ts`의 `toBody/toItem`에서 `extendedProperties.private`에 매핑
- 새 알림 종류 → `notify/notifier.ts`의 `tick`에 규칙 추가

## 명령어

```powershell
npm run dev        # 개발 서버 (http://localhost:5173)
npm run build      # 타입 검사 + 배포용 빌드 (dist/)
npm run build:app  # 안드로이드 앱에 넣을 화면 빌드 (APK는 GitHub Actions에서 생성)
npm run typecheck  # 타입 검사만
npm test           # 자동 테스트
```

## 다음 단계 후보

- 구글 연결 1시간 만료 개선, 검색, 카테고리/태그, 반복 규칙 세분화(요일 선택·종료일), 위젯 등
