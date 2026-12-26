# 현자 배틀로얄 홈페이지

[공개 주소](https://hyunja-arena.gywkd77.chatgpt.site) · [인터넷 경기 운영](../Server/README.md#고정-qr로-인터넷-경기-열기)

## 로컬 검증

Server 폴더에 기존 게임 의존성을 설치한 뒤 프로젝트 루트에서 실행한다. Chrome 검사는 창을 띄우지 않는다.

```powershell
node Sites/build.mjs
node --test Sites/worker.test.mjs Server/test/portal.test.js
node Sites/check.mjs
node Sites/admin-check.mjs
```

- `build.mjs`는 게임의 전장과 캐릭터, 카드 데이터를 읽어 `Logs/sites`에 독립 실행형 Worker를 만들고 `hyunja-qr.png`를 갱신한다. 고정 주소의 원본은 `Server/src/portal.js`다.
- `check.mjs`는 로컬에서 네 가지 화면 크기와 QR 해독, 무공 도감, 모의 입장을 검사한다. `--live`는 경기가 없을 때 공개 홈페이지의 대기 화면과 도감, QR을 검사한다. 화면 캡처는 `Logs`에 저장한다.
- `/api/match`는 공개 조회 시 참가·관전·결과·대기 상태만 제공한다. `/join`은 클릭 시점에 저장소에서 활성 경기를 확인해 같은 탭으로 이동시킨다. 실제 참가와 복귀는 기존 게임 서버가 처리한다.
- 진행자 PC에서 서명한 경기 정보 한 건을 R2의 `current-match.json`에 보관한다. 공개키와 갱신 시각을 검사하고, 저장된 서버 시작 시각과 요청 순번보다 오래된 갱신은 거절한다. 이 갱신 요청에는 서명 키, 참가자 명단, 참가자 쿠키를 포함하지 않는다.

## 진행자 화면

[경기 관리](https://hyunja-arena.gywkd77.chatgpt.site/admin)는 PC에서 실행 중인 게임 서버를 제어한다. [운영 순서](../Server/README.md#홈페이지에서-경기-관리하기)를 참고한다.

- 관리 대기 중에는 서명된 `standby` 상태를 받아 PC의 `/host-ready`를 확인한다. 일반 방문자에게는 참가 주소를 제공하지 않는다. 개설한 뒤에는 기존 대기실 검사를 거친다.
- `POST /api/admin`은 같은 출처의 JSON 요청만 처리한다. 서명으로 등록된 현재 서버의 `/host`로만 전달한다. 로그인 시 PC가 확인한 진행자 코드는 6시간 동안 해당 API 경로의 Secure·HttpOnly 쿠키에 보관한다. PC를 재시작하면 기존 쿠키를 거부한다. 관리자가 조회하는 참가자 명단과 진행자 코드는 R2에 저장하지 않는다.
- PC가 최종적으로 코드와 회차를 확인하고 요청을 처리한다. 관리자 화면을 열어 두면 2초마다 명단과 상태를 조회한다. 전투 중 휴대폰으로 전송하는 데이터는 바뀌지 않는다.
- `admin-check.mjs`는 실제 PC 서버와 로컬 Worker, Chrome으로 로그인 실패·성공, 새로고침, 최소 인원, 개설 취소·승인, 두 명 입장, 시작, 모의 종료, 다음 경기와 로그아웃을 검사한다.

## Sites 재배포

1. 기존 Sites 프로젝트 `appgprj_6b301f011c68819193be74b009378e5d`의 소스를 Sites 플러그인으로 `.sites-worker`에 연다. 현재 공개 주소와 공개 범위를 유지한다.
2. 프로젝트 루트에서 `node Sites/build.mjs --publish`와 `node .sites-worker/scripts/validate-artifact.mjs`를 실행한다. Worker 원본과 배포 결과가 함께 갱신된다. `BUCKET` 연결과 기존 환경 변수를 보존한다.
3. Sites 전용 체크아웃만 Sites 게시 절차로 배포한다. 게임 저장소와 운영 키를 게시 소스에 넣지 않는다.
4. 대기 상태에서 공개 화면을 확인한다. 인터넷 경기 실행 후 QR로 실제 대기실 입장, 동일 브라우저 복귀, 관전 전환, 다음 경기, 종료를 검사한다.
