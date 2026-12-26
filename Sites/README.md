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
- `POST /api/admin`은 같은 출처의 JSON만 허용한다. 공개 사이트에서 Sites가 검증한 ChatGPT 사용자 ID와 이메일을 확인한다. 소유자 이메일은 배포 시 소문자로 `ARENA_OWNER_EMAIL` 비밀 환경 변수에 등록한다. 미로그인은 401, 다른 계정은 403이다. 소유권이나 이메일이 변경되면 이 값도 바꾸고 재배포한다.
- PC는 매 실행 시 임의 키를 만들고 30초마다 바뀌는 인증값만 서명된 갱신에 담는다. Worker는 비공개 R2에서 유효한 공지 한 건을 읽고 해당 PC의 `/host`로만 요청을 보낸다. PC가 현재 또는 직전 구간의 인증값과 경기 회차, 동작을 검사한다. 명단은 저장하지 않고 관리자 화면에서 2초마다 새로 조회한다.
- 고정 QR은 홈 주소만 포함한다. PC가 보낸 서명된 공지의 `protected` 값으로 입장 화면을 확인한다. 참가번호는 소유자 전용 관리 응답과 PC의 공용 화면에만 표시하고, 참가자는 PC 터널의 같은 출처로 번호를 제출한다. 공개 상태 조회와 리디렉션, 공지 저장소에는 번호를 기록하지 않는다. 번호는 경기 종료 시 만료된다.
- `admin-check.mjs`는 로컬에서 Sites의 인증 결과를 모의하고 실제 게임 서버와 Chrome을 사용한다. 익명·다른 계정·소유자 권한, 세션 만료, 최소 인원, 방 개설, 번호 발급과 공용 화면 표시, 오입력과 정상 입장, 강제 퇴장과 재접속, 시작, 모의 종료, 다음 경기의 번호 교체와 방 닫기를 확인한다. 운영 계정의 ChatGPT 로그인은 배포 후 별도 확인한다.

## Sites 재배포

1. 기존 Sites 프로젝트 `appgprj_6b301f011c68819193be74b009378e5d`의 소스를 Sites 플러그인으로 `.sites-worker`에 연다. 현재 공개 주소와 공개 범위를 유지한다.
2. 프로젝트 루트에서 `node Sites/build.mjs --publish`와 `node .sites-worker/scripts/validate-artifact.mjs`를 실행한다. Worker 원본과 배포 결과가 함께 갱신된다. `BUCKET` 연결과 기존 환경 변수를 보존한다.
3. Sites 전용 체크아웃만 Sites 게시 절차로 배포한다. 게임 저장소와 운영 키를 게시 소스에 넣지 않는다.
4. 대기 상태에서 공개 화면을 확인한다. 인터넷 경기 실행 후 QR로 실제 대기실 입장, 동일 브라우저 복귀, 관전 전환, 다음 경기, 종료를 검사한다.
