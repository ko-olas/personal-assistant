# 개인 일정 비서 — 작업 메모

- 사용자는 개발 경험이 없음: 설정 작업은 한국어로 단계별 안내, 응답도 한국어.
- 개인 일정 전용(업무와 분리). 저장소는 구글 캘린더 전용 캘린더 → 갤럭시 캘린더 동기화가 폰 연동의 핵심.
- 스택: Vite + React + TypeScript + FullCalendar **v6** (v7 아님, 버전 섞지 말 것) + vite-plugin-pwa.
- 구조·확장 방법은 README.md 참고. 화면 코드는 `Store` 인터페이스에만 의존해야 함.
- 가계부(`src/ledger`)는 캘린더와 연동하지 않음. 구글 시트 저장(권한은 drive.file만), 분류는 기기 안 낱말 규칙 + 사용자가 고친 내용 학습.
- 구글 시트에 행을 추가할 때 `values:append` 금지: 숨긴 A열(id)을 건너뛰어 한 칸 밀림. `appendCells` 사용. 가짜 서버 테스트만으로는 못 잡으니 실제 시트 확인 필요.
- 켜져 있는 앱은 `src/lib/autoUpdate.ts`가 새 버전으로 새로고침함(입력·저장 중엔 대기). 내장 브라우저는 서비스 워커를 지원하지 않으니 시험은 헤드리스 크롬으로. 버전은 설정 맨 아래.
- 폰 아침 브리핑은 `scripts/아침브리핑.gs`(사용자가 Apps Script에 붙여넣음). 제목 접두어 `☀ 브리핑`과 할 일 `☐/✔`는 `googleStore.ts`와 맞춰야 함.
- 검증: `npm test`, `npm run build` 후 `.claude/launch.json`의 `assistant-dev`로 실행해 브라우저에서 확인.
- 진행 상황(2026-12-19): 구글 OAuth(테스트 모드, 원본 http://localhost:5173) 연결 완료, 갤럭시 캘린더 동기화·폰 알림·PC 알림 동작 확인됨. 클라이언트 ID는 사용자 브라우저 localStorage에만 있음(저장소에 넣지 말 것).
- 배포: GitHub `ko-olas/personal-assistant`(공개) → Pages https://ko-olas.github.io/personal-assistant/ , main 푸시 시 자동 배포. 커밋 이메일은 GitHub noreply 주소 사용(개인 이메일 노출 금지).
- Node는 `C:\Program Files\nodejs` (PATH가 안 잡혀 있으면 Machine PATH 다시 읽기).
