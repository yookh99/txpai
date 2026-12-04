# txpai: 분산제 설계 모델

**입자**(예: CNT)와 **용매**(예: 물)를 선택하면 분산제를 설계하고 추천하는 모델입니다.
개발 방식은 AlphaFold를 벤치마킹했습니다.

| AlphaFold | 이 모델 |
|---|---|
| 단일 표현 + pair representation | 분산제·입자·용매 descriptor + **쌍 상호작용 특징** (π-π anchor, 소수성 흡착, 정전기 흡착·반발, HLB-용매 정합, Hansen 거리) |
| 구조 예측 네트워크 | **Forward model**: 부트스트랩 Gradient Boosting 앙상블 → 30일 안정성, D50, 제타전위 |
| pLDDT | **신뢰도 0~100** (앙상블 불일치 + 학습 데이터와의 거리), 예측 ±σ (out-of-bag 잔차 포함) |
| RFdiffusion/ProteinMPNN + AF 검증 | **anchor–linker–tail 생성기** + 카탈로그 → forward model로 점수화 + 최적 배합비 탐색 |
| CASP 블라인드 평가 | 분산제·입자·용매 **그룹 교차검증** |
| Self-distillation | 가상/시뮬레이션 데이터 사전학습 → 실측 데이터 추가 학습 |

> ⚠️ **현재 기본 모델은 물리 규칙 기반 가상 데이터(`synthetic.py`)로 학습되어 있습니다.**
> 파이프라인 시연용이며 예측값은 실측값이 아닙니다. 실측 데이터(`measurements_template.csv` 형식)로 다시 학습해야 실제로 사용할 수 있습니다.

## 실행

### 더블클릭으로 실행 (권장)
미리 [Python 3.10 이상](https://www.python.org/downloads/)만 설치해 두면 됩니다. Windows에서는 설치할 때 **"Add Python to PATH"**를 체크하세요.

| OS | 실행 파일 | 비고 |
|---|---|---|
| Windows | `run_windows.bat` 더블클릭 | 앱을 종료하려면 검은 창을 닫으세요 |
| macOS | `run_mac.command` 더블클릭 | 처음에 "확인되지 않은 개발자" 경고가 뜨면 **우클릭 → 열기**를 누르세요. ZIP으로 받았다면 터미널에서 `chmod +x run_mac.command`를 한 번 실행하세요 |
| Linux | `./run_mac.command` | |

- 처음 실행할 때는 프로젝트 폴더 안에 전용 Python 환경(`.venv`)을 만들고 패키지를 설치합니다(몇 분). 그 다음부터는 바로 실행됩니다.
- `requirements.txt`가 바뀌면 다음 실행 때 자동으로 다시 설치합니다.
- 브라우저가 열리지 않으면 주소창에 `http://localhost:8501`을 입력하세요.

### 직접 실행
```bash
pip install -r requirements.txt
streamlit run app.py          # 브라우저에서 http://localhost:8501
```

처음 실행할 때 기본 모델을 학습합니다(약 30초). 학습된 모델은 `models/default.joblib`에 저장됩니다.

### UI 구성
- **🔬 분산제 추천**: 입자·용매·농도·pH를 입력하면 후보(카탈로그 21종, 신규 조합 설계 230여 종, 직접 입력 SMILES)를 6단계 배합비로 평가합니다. 결과로 순위, 최적 비율, 안정성 ±σ, 신뢰도, 예상 분산 기작, 분자 구조, 배합비 곡선을 보여줍니다. "탐색" 전략을 고르면 불확실한 후보에 가산점을 줘서 다음 실험 후보를 고를 수 있습니다.
- **📈 단일 배합 예측**: 특정 분산제와 배합비에 대한 예측값과 descriptor를 보여줍니다.
- **🧪 데이터 & 학습**: 템플릿 다운로드 → CSV 업로드 → 스키마 검증 → 학습 + 블라인드 교차검증 → 활성 모델 지정 및 다운로드
- **📚 카탈로그**, **ℹ️ 모델 구조**

### CLI
```bash
python -m dispersant_design screen --particle MWCNT --solvent WATER --wt 1.0 --top 10
python -m dispersant_design validate my_measurements.csv
python -m dispersant_design train --data my_measurements.csv --out models/default.joblib
python -m dispersant_design evaluate --data my_measurements.csv --group dispersant_id
python -m dispersant_design synth --n 4000 --out synthetic_measurements.csv
pytest -q
```

## 구조

```
app.py                         Streamlit UI
dispersant_design/
  schema.py                    Particle / Solvent / Dispersant / Conditions, 측정 데이터 스키마·검증
  catalog.py                   카탈로그 로더
  features.py                  descriptor + 쌍 상호작용 특징 (HLB, π-π anchor, 전하, Hansen 거리 ...)
  generate.py                  anchor–linker–tail 조합 생성기 + 합성 난이도(SA score) 필터
  model.py                     앙상블 forward model, 불확실성/신뢰도, 그룹 교차검증
  screen.py                    역설계(후보 × 배합비 스크리닝), 기작 설명, 배합비 곡선
  synthetic.py                 가상 데이터 생성기 (시연용, 실측값 아님)
  data/                        particles.csv, solvents.csv, dispersants.csv, measurements_template.csv
tests/
```

## 실측 데이터 형식 (`dispersant_design/data/measurements_template.csv`)
`particle_id, solvent_id, dispersant_id | dispersant_smiles, particle_wt_pct, dispersant_ratio, sonication_j_per_ml, ph, stability_30d (0~1, UV-Vis 흡광도 보존율), d50_nm, zeta_mv ...`
- 카탈로그에 없는 분산제는 `dispersant_smiles`를 적습니다(고분자는 대표 올리고머 SMILES와 `dispersant_mw`).
- 새 입자나 용매는 `data/particles.csv`, `data/solvents.csv`에 물성을 추가합니다.
- **실패한 실험도 반드시 포함하세요.** 음성 데이터가 없으면 모델이 낙관적으로 편향됩니다.

## 로드맵
1. 문헌·특허 데이터 추출(LLM)과 사내 실험 데이터를 표준화해 실측 DB 구축 ← **최우선**
2. MD/DFT 흡착 에너지, COSMO-RS 특징 추가
3. 사전학습 분자 임베딩(Uni-Mol 등)과 cross-attention 모델
4. 학습형 조건부 생성기(RL/diffusion)와 고분자 표현(BigSMILES)
5. 실험과 재학습을 연결하는 Active learning 폐루프
