# txpai: 베터리얼 전자결재·근태 시스템

다우오피스(전자결재·근태관리)를 대체할 자체 시스템입니다. 현재 **시제품(v0.1)** 단계입니다.

## 실행

Node.js 22.5 이상이 필요합니다. DB는 Node 내장 SQLite라 따로 설치할 것이 없습니다.

```bash
npm install
npm start          # http://localhost:3000
```

- 예시 계정: `ceo`, `head`, `fin`, `lab`, `staff`, `prod1`, `prod2`, `sales`. 비밀번호는 모두 `pass1234`이고, 전부 가상 인물입니다.
- 데이터는 `data/approval.db`에 저장됩니다. 지우면 예시 데이터로 다시 시작합니다.
- 환경변수: `PORT`(기본 3000), `DB_FILE`(DB 파일 경로)

## 브라우저 체험판

서버 없이 브라우저 안에서만 돌아가는 체험판을 만들 수 있습니다. `server/` 코드를 그대로 브라우저용으로 묶고(SQLite는 sql.js), 화면의 `/api` 요청을 브라우저 안에서 처리합니다. 데이터는 그 브라우저(localStorage)에만 저장됩니다.

```bash
node demo/build.js            # dist-demo/ 에 index.html, demo.js, app.js 생성
node test/demo-smoke.js       # 체험판 작동 확인 (Playwright)
```

체험판에서는 파일 내려받기와 인쇄가 막혀 있어, CSV는 표 미리보기로, 첨부는 안내로 대신합니다.

## 테스트

```bash
npm test           # 근태 계산 단위 테스트 + API 시나리오 테스트
npm run e2e        # 브라우저 작동 테스트 (Playwright 필요, 스크린샷은 e2e-shots/)
```

## 시제품에 들어 있는 기능

| 영역 | 기능 |
|---|---|
| 전자결재 | 양식 6종(일반기안·구매품의·지출결의·출장경비·휴가·근태정정), 순차 결재·합의·참조, 승인·반려(사유 필수)·전결·회수·재기안, 임시저장, 사업장별 문서번호(`P2-2026-0001`), 관련문서(원품의) 연결, 첨부(10MB), 결재란·인쇄/PDF, 문서함 6종과 검색, 결재선 즐겨찾기, 처리 이력, 결재 후 위변조 확인(해시) |
| 지출·회계 | 외화 항목과 원화 환산, 결재 완료 후 지급 처리(지급일·지급액·수수료·상태)와 송금 증빙, 중복 지급 방지, iCUBE 업로드용 CSV, 지출결의 데이터 API(`/api/expense-items`, AI 자동화 연계용) |
| 근태 | 출퇴근 기록 CSV 가져오기(지문인식기 대체), 사업장별 근무시간 기준 지각·조퇴·결근·기록누락·초과근무 판정, 휴일근무, 반차, 연차 자동 발생(근로기준법 제60조)·잔여 확인, 휴가 결재 → 연차 차감·근태 반영, 근태 정정 결재 → 자동 반영과 이력(마감 후 정정 표시), 일별 현황, 월 집계·마감, 급여용 CSV |
| 알림 | 결재 요청·완료·반려·지급 대기 알림을 알림함에 기록 (운영 시 Outlook·Teams로 발송) |

## 운영 전에 바꿔야 할 것 (확인 필요)

| 항목 | 지금 | 운영 시 |
|---|---|---|
| 로그인 | 아이디·비밀번호 | Microsoft 계정 SSO (Entra ID 앱 등록 필요) |
| 직원·조직 | 예시 데이터 | M365(Entra ID) 동기화 |
| 출퇴근 기록 | CSV 가져오기 | 지문인식기 기종 확인 후 자동 수집 |
| 알림 | 알림함 | Outlook 메일·Teams 발송 (Graph API) |
| 양식 | 예시 6종 | 다우오피스 현행 양식 조회 결과 반영 |
| iCUBE CSV 열 구성 | 임시 | 경영지원본부 업로드 양식에 맞춤 |
| 공휴일 | 주말만 휴무 처리 | 공휴일·회사 휴일 달력 |
| 서버 | 로컬 실행 | 클라우드 서버, HTTPS, 백업 |

## 기획 문서

| 문서 | 내용 |
|---|---|
| [docs/01-feature-inventory.md](docs/01-feature-inventory.md) | 다우오피스 기능 인벤토리: 사용빈도·중요도·난이도·외부대체·법적영향·우선순위 |
| [docs/feature-inventory.csv](docs/feature-inventory.csv) | 위 인벤토리 원본 (엑셀 편집용) |
| [docs/02-preparation.md](docs/02-preparation.md) | 사전 준비 사항: 사용 데이터, 계약 구조, 과거 문서 보존, 규정, TCO, 전환 계획 |
| [docs/03-recommendation.md](docs/03-recommendation.md) | 개발 범위 제안 (전체 vs 선별) 및 단계별 계획 |
| [docs/04-management-support-analysis.md](docs/04-management-support-analysis.md) | 경영지원본부 업무(더존·다우오피스)와 전자결재·근태 연계 분석, 확인된 결재 흐름·양식 |
