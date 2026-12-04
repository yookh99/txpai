"""docs/feature-inventory.csv → docs/01-feature-inventory.md 재생성.
사용법: python3 scripts/gen_inventory_md.py
"""
import csv
from collections import Counter, OrderedDict
from pathlib import Path

DOCS = Path(__file__).resolve().parent.parent / "docs"
rows = list(csv.DictReader(open(DOCS / "feature-inventory.csv", encoding="utf-8")))

def table(rs):
    out = ["| ID | 기능 | 빈도 | 중요도 | 난이도 | 외부대체 | 법적영향 | 우선순위 | 비고 |",
           "|---|---|---|---|---|---|---|---|---|"]
    for r in rs:
        out.append(f"| {r['ID']} | **{r['기능']}**<br>{r['설명']} | {r['사용빈도(추정)']} | {r['중요도']} | "
                   f"{r['개발난이도(1-5)']} | {r['외부대체']} | {r['법적·감사영향']} | {r['우선순위']} | {r['비고']} |")
    return "\n".join(out)

groups = OrderedDict()
for r in rows:
    groups.setdefault((r["모듈"], r["분류"]), []).append(r)
c = Counter(r["우선순위"] for r in rows)
confirmed = [r for r in rows if "(확인)" in r["사용빈도(추정)"]]
body = "\n\n".join(f"### {m} › {g}\n\n" + table(rs) for (m, g), rs in groups.items())

md = f"""# 01. 다우오피스 사용 기능 인벤토리

> **주의: 사용빈도는 대부분 추정값입니다.** 일반적인 중소기업의 다우오피스 사용 패턴을 기준으로 작성한 가정치이며,
> 베터리얼의 실제 사용 데이터로 교정해야 합니다. 빈도에 `(확인)`이 붙은 항목은 베터리얼이 확인해 준 값입니다
> (현재 {len(confirmed)}개). 데이터 확보 방법은 [02-preparation.md](02-preparation.md) §1 참고.
> 원본 데이터: [feature-inventory.csv](feature-inventory.csv) · 이 문서는 `python3 scripts/gen_inventory_md.py`로 생성합니다.

## 평가 기준

| 기준 | 값 | 의미 |
|---|---|---|
| 사용빈도 | 매일 / 주간 / 월간 / 드묾 / 1회성 / 미사용 | 전사 기준 해당 기능이 쓰이는 주기. `(확인)` = 실제 확인된 값 |
| 중요도 | 필수 / 높음 / 보통 / 낮음 | 없으면 업무가 멈추는가(필수) ~ 없어도 무방(낮음) |
| 개발난이도 | 1~5 | 1 = 1~2일, 3 = 1~2주, 5 = 1개월 이상 또는 지속 운영 부담이 큼 |
| **외부대체** (추가) | 가능 / 부분 / 불가 | 저가·무료 외부 서비스로 대체할 수 있는가 |
| **법적·감사영향** (추가) | 상 / 중 / 하 | 세무조사·회계감사·노동법상 기록 보존과 관련되는가 |
| **우선순위** (종합) | P0 / P1 / P2 / 확인 / 제외 | P0 = 전환 시점 필수(MVP), P1 = 전환 후 3개월 내, P2 = 필요 시, 확인 = 사용 여부 확인 후 결정, 제외 = 개발하지 않음 |

## 요약

- 전체 {len(rows)}개 항목 (전자결재 {sum(r['모듈']=='전자결재' for r in rows)}개, 근태관리 {sum(r['모듈']=='근태관리' for r in rows)}개, 그 외 그룹웨어 {sum(r['모듈']=='그룹웨어' for r in rows)}개)
- P0 {c['P0']}개 · P1 {c['P1']}개 · P2 {c['P2']}개 · 확인 {c['확인']}개 · 제외 {c['제외']}개
- **확인된 사실:** 다우오피스는 **전자결재 + 근태관리(출퇴근 지문인증 연동)** 위주로 사용합니다. 메일·채팅·캘린더 등 M365와 겹치는 기능은 MS만 쓰고, 설문·예약·커뮤니티·자료실 등 나머지 메뉴는 쓰지 않습니다.
- **결론:** 전자결재와 근태관리 두 모듈만 선별 개발합니다. 그룹웨어 기능 14개는 전부 미사용이거나 M365로 이미 대체돼 있어 개발하지 않습니다.

## 상세

{body}
"""
(DOCS / "01-feature-inventory.md").write_text(md, encoding="utf-8")
print(f"wrote 01-feature-inventory.md ({len(rows)} rows)")
