"""Streamlit UI for the dispersant design model.

Run:  streamlit run app.py
"""
from __future__ import annotations

import io

import altair as alt
import pandas as pd
import streamlit as st
from rdkit import Chem
from rdkit.Chem import Descriptors, Draw

from dispersant_design import get_default_model
from dispersant_design.catalog import DATA_DIR, load_dispersants, load_particles, load_solvents
from dispersant_design.features import dispersant_descriptors, target_hlb
from dispersant_design.generate import generate_library
from dispersant_design.model import DispersionModel, cross_validate
from dispersant_design.schema import Dispersant, validate_measurements
from dispersant_design.screen import candidate_pool, dose_response, recommend
from dispersant_design.synthetic import make_synthetic_dataset

st.set_page_config(page_title="분산제 설계 모델", page_icon="🧪", layout="wide")

PARTICLES = load_particles()
SOLVENTS = load_solvents()
DISPERSANTS = load_dispersants()


@st.cache_resource(show_spinner="기본 모델 준비 중 (최초 1회 학습, 약 30초)...")
def default_model() -> DispersionModel:
    return get_default_model()


def active_model() -> DispersionModel:
    return st.session_state.get("model") or default_model()


def mol_image(smiles: str, size=(380, 260)):
    mol = Chem.MolFromSmiles(smiles)
    return Draw.MolToImage(mol, size=size) if mol is not None else None


def custom_dispersants(text: str) -> tuple[list[Dispersant], list[str]]:
    out, bad = [], []
    for i, line in enumerate(l.strip() for l in text.splitlines()):
        if not line:
            continue
        name, _, smi = line.partition(",") if "," in line else (f"Custom-{i + 1}", "", line)
        smi = smi.strip() or name.strip()
        mol = Chem.MolFromSmiles(smi)
        if mol is None:
            bad.append(line)
            continue
        out.append(Dispersant(id=f"CUSTOM-{i + 1}", name=name.strip(), smiles=smi,
                              dispersant_class="custom", mw=Descriptors.MolWt(mol), source="custom"))
    return out, bad


def entity_editor(kind: str, catalog: dict, fields: list[tuple[str, str]], default: str) -> dict:
    """Select a catalog entry, optionally overriding its properties."""
    ids = list(catalog)
    sel = st.selectbox(kind, ids, index=ids.index(default),
                       format_func=lambda k: f"{catalog[k].name} ({k})", key=f"sel_{kind}")
    base = catalog[sel].to_dict()
    with st.expander(f"{kind} 물성 확인/수정"):
        cols = st.columns(3)
        for j, (key, label) in enumerate(fields):
            val = base[key]
            base[key] = cols[j % 3].number_input(label, value=float(val), key=f"{kind}_{sel}_{key}",
                                                 format="%.3f")
    return base


PARTICLE_FIELDS = [("sp2_fraction", "sp2 분율"), ("size_nm", "크기 (nm)"), ("aspect_ratio", "종횡비"),
                   ("o_c_ratio", "O/C 산화도"), ("isoelectric_ph", "등전점 pH"), ("hamaker_zj", "Hamaker (zJ)"),
                   ("hsp_d", "HSP δD"), ("hsp_p", "HSP δP"), ("hsp_h", "HSP δH")]
SOLVENT_FIELDS = [("hsp_d", "HSP δD"), ("hsp_p", "HSP δP"), ("hsp_h", "HSP δH"), ("dielectric", "유전상수"),
                  ("viscosity_cp", "점도 (cP)"), ("surface_tension_mn_m", "표면장력 (mN/m)")]

# ----------------------------------------------------------------------------- sidebar
model = active_model()
with st.sidebar:
    st.title("🧪 분산제 설계 모델")
    st.caption("입자 + 용매 → 분산제 설계·추천")
    st.markdown(f"**활성 모델**  \n학습 데이터: `{model.data_source}`  \n학습 행 수: {model.trained_on:,}")
    if "synthetic" in model.data_source:
        st.warning("현재 모델은 **물리 규칙 기반 가상 데이터**로 학습되어 있습니다. "
                   "예측값은 파이프라인 시연용이며 실측값이 아닙니다. "
                   "'데이터 & 학습' 탭에서 실측 데이터로 다시 학습하세요.", icon="⚠️")
    if st.session_state.get("model") is not None and st.button("기본(가상) 모델로 되돌리기"):
        st.session_state.pop("model")
        st.rerun()

tab_rec, tab_pred, tab_data, tab_cat, tab_about = st.tabs(
    ["🔬 분산제 추천", "📈 단일 배합 예측", "🧪 데이터 & 학습", "📚 카탈로그", "ℹ️ 모델 구조"])

# ----------------------------------------------------------------------------- 1. recommend
with tab_rec:
    left, right = st.columns([1, 2.2], gap="large")
    with left:
        st.subheader("입력")
        particle = entity_editor("입자", PARTICLES, PARTICLE_FIELDS, "MWCNT")
        solvent = entity_editor("용매", SOLVENTS, SOLVENT_FIELDS, "WATER")
        st.caption(f"용매 기준 권장 HLB ≈ **{target_hlb(solvent):.0f}**")
        c1, c2 = st.columns(2)
        wt = c1.number_input("입자 농도 (wt%)", 0.01, 20.0, 1.0, 0.1)
        ph = c2.number_input("pH", 1.0, 13.0, 7.0, 0.5, disabled=not solvent["protic"],
                             help="양성자성 용매(물, 알코올)에서만 적용")
        son = st.slider("초음파 에너지 (J/mL)", 100, 3000, 500, 100)
        st.markdown("**후보 분자 범위**")
        use_cat = st.checkbox(f"상용/문헌 분산제 카탈로그 ({len(DISPERSANTS)}종)", True)
        use_gen = st.checkbox(f"신규 설계 후보: anchor–linker–tail 조합 ({len(generate_library())}종)", True)
        smiles_text = st.text_area("직접 입력 (한 줄에 하나: `이름, SMILES` 또는 SMILES)", height=80,
                                   placeholder="Pyrene-PEG6, O=C(CCCc1ccc2ccc3cccc4ccc1c2c34)NCCOCCOCCOCCOCCOCCOC")
        commercial_only = st.checkbox("상용 구매 가능 물질만", False)
        explore = st.select_slider("추천 전략", options=[0.0, 0.5, 1.0, 2.0], value=0.0,
                                   format_func=lambda v: {0.0: "활용 (예측 최고)", 0.5: "약간 탐색",
                                                          1.0: "탐색", 2.0: "강한 탐색 (실험 설계용)"}[v],
                                   help="탐색: 불확실성이 큰 후보에 가산점을 줍니다 (평균 + k·σ). 다음 실험 후보를 고를 때 사용하세요.")
        top = st.slider("표시 개수", 5, 50, 15)
        run = st.button("분산제 설계 실행", type="primary", use_container_width=True)

    with right:
        if run:
            customs, bad = custom_dispersants(smiles_text)
            if bad:
                st.error(f"해석할 수 없는 SMILES: {bad}")
            pool = candidate_pool(use_cat, use_gen, customs)
            if not pool:
                st.error("후보 분자 범위를 하나 이상 선택하세요.")
            else:
                cond = {"particle_wt_pct": wt, "ph": ph, "sonication_j_per_ml": son}
                with st.spinner(f"{len(pool)}개 후보 × 6개 배합비 평가 중..."):
                    res = recommend(model, particle, solvent, cond, candidates=pool, exploration=explore,
                                    commercial_only=commercial_only, top=top)
                st.session_state["rec"] = {"res": res, "particle": particle, "solvent": solvent, "cond": cond}

        rec = st.session_state.get("rec")
        if rec is None:
            st.info("왼쪽에서 입자와 용매를 고르고 **분산제 설계 실행**을 누르세요.")
        elif rec["res"].empty:
            st.warning("조건을 만족하는 후보가 없습니다.")
        else:
            res = rec["res"]
            st.subheader(f"추천 결과: {rec['particle']['name']} in {rec['solvent']['name']}")
            best = res.iloc[0]
            m1, m2, m3, m4 = st.columns(4)
            m1.metric("1순위", best["name"][:28])
            m2.metric("예측 30일 안정성", f"{best['stability']:.2f}", f"±{best['stability_std']:.2f} (1σ)",
                      delta_color="off")
            m3.metric("권장 분산제:입자 비율", f"{best['best_ratio']:g} : 1")
            m4.metric("신뢰도 (pLDDT 유사)", f"{best['confidence']:.0f} / 100")

            show = res[["name", "source", "best_ratio", "stability", "stability_std", "confidence",
                        "d50_nm", "zeta_mv", "hlb", "sa_score", "mechanism"]].copy()
            show["source"] = show["source"].map({"catalog": "카탈로그", "generated": "신규 설계",
                                                 "custom": "직접 입력"})
            st.dataframe(
                show, use_container_width=True, height=min(38 * len(show) + 40, 600),
                column_config={
                    "name": st.column_config.TextColumn("분산제", width="medium"),
                    "source": "출처",
                    "best_ratio": st.column_config.NumberColumn("최적 비율", format="%.2g"),
                    "stability": st.column_config.ProgressColumn("30일 안정성", min_value=0, max_value=1,
                                                                 format="%.2f"),
                    "stability_std": st.column_config.NumberColumn("±σ", format="%.2f"),
                    "confidence": st.column_config.ProgressColumn("신뢰도", min_value=0, max_value=100,
                                                                  format="%.0f"),
                    "d50_nm": st.column_config.NumberColumn("D50 (nm)", format="%.0f"),
                    "zeta_mv": st.column_config.NumberColumn("제타 (mV)", format="%.0f"),
                    "hlb": st.column_config.NumberColumn("HLB", format="%.1f"),
                    "sa_score": st.column_config.NumberColumn("합성난이도", format="%.1f",
                                                              help="SA score 1(쉬움)~10(어려움)"),
                    "mechanism": st.column_config.TextColumn("예상 분산 기작", width="large"),
                })
            st.download_button("결과 CSV 다운로드", res.to_csv(index=True).encode("utf-8-sig"),
                               "dispersant_recommendation.csv", "text/csv")

            st.divider()
            pick = st.selectbox("후보 상세 보기", res.index, format_func=lambda i: f"{i}. {res.loc[i, 'name']}")
            row = res.loc[pick]
            d1, d2 = st.columns([1, 1.6])
            with d1:
                img = mol_image(row["smiles"])
                if img is not None:
                    st.image(img)
                st.code(row["smiles"], language=None)
                st.markdown(f"**기작:** {row['mechanism']}")
                if row["notes"]:
                    st.caption(row["notes"])
            with d2:
                d = next(c for c in candidate_pool(True, True, custom_dispersants(smiles_text)[0])
                         if c.id == row["id"]) if row["source"] != "custom" else \
                    Dispersant(id=row["id"], name=row["name"], smiles=row["smiles"], source="custom")
                dr = dose_response(model, rec["particle"], rec["solvent"], rec["cond"], d)
                dr["lo"] = (dr["stability_30d_mean"] - 2 * dr["stability_30d_std"]).clip(0, 1)
                dr["hi"] = (dr["stability_30d_mean"] + 2 * dr["stability_30d_std"]).clip(0, 1)
                x = alt.X("ratio:Q", scale=alt.Scale(type="log"), title="분산제 : 입자 질량비")
                band = alt.Chart(dr).mark_area(opacity=0.2).encode(x=x, y="lo:Q", y2="hi:Q")
                line = alt.Chart(dr).mark_line(point=True).encode(
                    x=x, y=alt.Y("stability_30d_mean:Q", title="예측 30일 안정성", scale=alt.Scale(domain=[0, 1])),
                    tooltip=[alt.Tooltip("ratio:Q", format=".2f"), alt.Tooltip("stability_30d_mean:Q", format=".2f"),
                             alt.Tooltip("stability_30d_std:Q", format=".2f")])
                st.altair_chart((band + line).properties(height=300, title="배합비 곡선 (음영: ±2σ)"),
                                use_container_width=True)

# ----------------------------------------------------------------------------- 2. single prediction
with tab_pred:
    st.subheader("단일 배합 예측 (Forward model)")
    a, b = st.columns([1, 1.6], gap="large")
    with a:
        p_id = st.selectbox("입자", list(PARTICLES), index=list(PARTICLES).index("MWCNT"),
                            format_func=lambda k: PARTICLES[k].name, key="sp_p")
        s_id = st.selectbox("용매", list(SOLVENTS), format_func=lambda k: SOLVENTS[k].name, key="sp_s")
        mode = st.radio("분산제", ["카탈로그", "SMILES 입력"], horizontal=True)
        if mode == "카탈로그":
            d_id = st.selectbox("카탈로그 분산제", list(DISPERSANTS), format_func=lambda k: DISPERSANTS[k].name)
            disp = DISPERSANTS[d_id]
        else:
            smi = st.text_input("SMILES", "CCCCCCCCCCCCc1ccc(cc1)S(=O)(=O)[O-].[Na+]")
            mol = Chem.MolFromSmiles(smi)
            disp = Dispersant(id="CUSTOM", name="Custom", smiles=smi,
                              mw=Descriptors.MolWt(mol) if mol else None) if mol else None
            if mol is None:
                st.error("SMILES를 해석할 수 없습니다.")
        wt2 = st.number_input("입자 농도 (wt%)", 0.01, 20.0, 1.0, 0.1, key="sp_wt")
        ratio = st.number_input("분산제 : 입자 질량비", 0.01, 20.0, 1.0, 0.1)
        ph2 = st.number_input("pH", 1.0, 13.0, 7.0, 0.5, key="sp_ph")
    with b:
        if disp is not None:
            cond = {"particle_wt_pct": wt2, "ph": ph2, "sonication_j_per_ml": 500}
            dr = dose_response(model, PARTICLES[p_id].to_dict(), SOLVENTS[s_id].to_dict(), cond, disp,
                               ratios=[ratio])
            r0 = dr.iloc[0]
            k1, k2, k3, k4 = st.columns(4)
            k1.metric("30일 안정성", f"{r0['stability_30d_mean']:.2f}", f"±{r0['stability_30d_std']:.2f} (1σ)",
                      delta_color="off")
            k2.metric("D50 (nm)", f"{r0['d50_nm_mean']:.0f}")
            k3.metric("제타전위 (mV)", f"{r0['zeta_mv_mean']:.0f}")
            k4.metric("신뢰도", f"{r0['confidence']:.0f}")
            desc = dispersant_descriptors(disp.smiles, disp.mw, disp.is_polymer)
            img = mol_image(disp.smiles)
            c_img, c_desc = st.columns([1, 1])
            if img is not None:
                c_img.image(img)
            c_desc.dataframe(pd.DataFrame({
                "descriptor": ["HLB (추정)", "logP", "방향족 최대 고리계 원자수", "EO 단위", "강산성기",
                               "약산성기", "양이온기", "소수성 탄소"],
                "value": [desc["d_hlb"], desc["d_logp"], desc["d_largest_arom"], desc["d_eo_units"],
                          desc["d_strong_anion"], desc["d_weak_anion"], desc["d_cation"], desc["d_hydrophobic_c"]],
            }).round(2), hide_index=True, use_container_width=True)

# ----------------------------------------------------------------------------- 3. data & training
with tab_data:
    st.subheader("실측 데이터로 모델 학습")
    st.markdown(
        "1. 템플릿을 내려받아 측정값을 채웁니다 (실패한 실험도 포함하세요).  \n"
        "2. CSV를 업로드하면 스키마를 검증합니다.  \n"
        "3. 학습 후 **분산제 그룹 교차검증**(학습에 없던 분산제에 대한 블라인드 테스트) 결과를 확인하고 활성 모델로 지정합니다.")
    st.download_button("측정 데이터 템플릿 (CSV)", (DATA_DIR / "measurements_template.csv").read_bytes(),
                       "measurements_template.csv", "text/csv")
    up = st.file_uploader("측정 데이터 CSV 업로드", type="csv")
    use_syn = st.checkbox("가상 데이터를 사전학습 데이터로 함께 사용 (실측 데이터가 적을 때)", value=True)
    if st.button("가상 데이터 샘플로 시연"):
        st.session_state["upload_df"] = make_synthetic_dataset(n=600, seed=42)
    if up is not None:
        st.session_state["upload_df"] = pd.read_csv(up)
    df_up = st.session_state.get("upload_df")
    if df_up is not None:
        st.dataframe(df_up.head(50), use_container_width=True, height=250)
        rep = validate_measurements(df_up, set(PARTICLES), set(SOLVENTS), set(DISPERSANTS))
        for w in rep.warnings:
            st.warning(w)
        if not rep.ok:
            st.error("검증 실패:\n\n" + "\n".join(f"- {e}" for e in rep.errors[:20]))
        else:
            st.success(f"검증 통과: {len(df_up)}행")
            group = st.selectbox("교차검증 그룹 기준", ["dispersant_id", "particle_id", "solvent_id"],
                                 format_func=lambda g: {"dispersant_id": "분산제 (새 분자 일반화)",
                                                        "particle_id": "입자 (새 입자 일반화)",
                                                        "solvent_id": "용매 (새 용매 일반화)"}[g])
            if st.button("학습 + 교차검증", type="primary"):
                train_df = df_up
                if use_syn:
                    train_df = pd.concat([make_synthetic_dataset(n=3000), df_up], ignore_index=True)
                with st.spinner("교차검증 중..."):
                    metrics, _ = cross_validate(df_up, group_col=group)
                with st.spinner("최종 모델 학습 중..."):
                    m = DispersionModel().fit(train_df)
                    m.data_source = f"업로드 데이터 {len(df_up)}행" + (" + synthetic 사전학습" if use_syn else "")
                st.session_state["model"] = m
                st.session_state["metrics"] = metrics
                buf = io.BytesIO()
                import joblib
                joblib.dump(m, buf)
                st.session_state["model_bytes"] = buf.getvalue()
                st.rerun()
    if "metrics" in st.session_state:
        st.markdown("**교차검증 결과 (블라인드)**")
        st.dataframe(pd.DataFrame(st.session_state["metrics"]).T.round(3), use_container_width=True)
        st.caption("coverage_2sigma: 실제값이 예측 ±2σ 안에 들어온 비율 (≈0.95이면 불확실성이 잘 보정된 것)")
        st.download_button("학습된 모델 다운로드 (.joblib)", st.session_state["model_bytes"], "model.joblib")

# ----------------------------------------------------------------------------- 4. catalog
with tab_cat:
    st.markdown("**입자**")
    st.dataframe(pd.DataFrame([p.to_dict() for p in PARTICLES.values()]), use_container_width=True, hide_index=True)
    st.markdown("**용매**")
    st.dataframe(pd.DataFrame([s.to_dict() for s in SOLVENTS.values()]), use_container_width=True, hide_index=True)
    st.markdown("**분산제 카탈로그**")
    st.dataframe(pd.DataFrame([d.to_dict() for d in DISPERSANTS.values()]), use_container_width=True, hide_index=True)
    st.markdown(f"**생성 후보 라이브러리** ({len(generate_library())}종, anchor × linker × tail)")
    st.dataframe(pd.DataFrame([d.to_dict() for d in generate_library()])[["id", "smiles", "mw", "notes"]],
                 use_container_width=True, hide_index=True, height=300)

# ----------------------------------------------------------------------------- 5. about
with tab_about:
    st.markdown("""
### AlphaFold 벤치마킹 구조

| AlphaFold | 이 모델 |
|---|---|
| 단일 표현 + **pair representation** | 분산제/입자/용매 descriptor + **쌍 상호작용 특징** (π-π anchor, 소수성 흡착, 정전기 흡착·반발, HLB-용매 정합, Hansen 거리) |
| 구조 예측 네트워크 | **Forward model**: 부트스트랩 Gradient Boosting 앙상블 → 30일 안정성, D50, 제타전위 |
| **pLDDT** 신뢰도 | 앙상블 불일치 + 학습 데이터와의 거리(novelty)로 계산한 **0~100 신뢰도**, 예측 ±σ (out-of-bag 잔차 포함) |
| RFdiffusion/ProteinMPNN + AF 검증 | **anchor–linker–tail 생성기** + 카탈로그 → forward model로 점수화 → 최적 배합비 탐색 |
| CASP 블라인드 평가 | **그룹 교차검증** (학습에 없던 분산제·입자·용매) |
| Self-distillation | 가상/시뮬레이션 데이터로 사전학습 후 실측 데이터 추가 |

### 파이프라인
`입자 + 용매 + 조건` → 후보 생성(카탈로그 + 조합 설계 + 직접 입력) → 특징 추출 → 앙상블 예측(배합비 6단계) → 필터(상용, 합성난이도) → 순위(활용/탐색) → 실험 → 데이터 추가 → 재학습

### 현재 한계와 다음 단계
- 기본 모델은 **물리 규칙 기반 가상 데이터**로 학습되어 있어 정량 예측력이 없습니다. 실측 DB 구축이 최우선입니다.
- 고분자는 대표 올리고머 SMILES + 분자량으로 근사합니다 → BigSMILES/조성 기반 표현으로 확장 필요.
- 다음 단계: 문헌·특허 데이터 추출, MD 흡착에너지 특징 추가, 사전학습 분자 임베딩, 학습형 생성 모델(RL/diffusion).
""")
