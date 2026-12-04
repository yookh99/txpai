"""Inverse design by screening: rank candidate dispersants for a particle + solvent."""
from __future__ import annotations

import numpy as np
import pandas as pd

from .catalog import load_dispersants
from .features import build_feature_frame, dispersant_descriptors, system_features, target_hlb
from .generate import generate_library, sa_score
from .model import DispersionModel
from .schema import Dispersant

DEFAULT_RATIOS = (0.1, 0.25, 0.5, 1.0, 2.0, 4.0)


def candidate_pool(include_catalog: bool = True, include_generated: bool = True,
                   custom: list[Dispersant] | None = None) -> list[Dispersant]:
    pool: list[Dispersant] = []
    if include_catalog:
        pool += list(load_dispersants().values())
    if include_generated:
        pool += list(generate_library())
    pool += custom or []
    return pool


def explain(f: dict) -> str:
    """Rule-based explanation of the dispersion mechanism for one formulation."""
    reasons = []
    if f["x_pi_anchor"] >= 8:
        reasons.append(f"π-π 흡착 (방향족 {int(f['d_largest_arom'])}원자 anchor)")
    elif f["x_pi_anchor"] >= 5:
        reasons.append("약한 π-π 흡착")
    if f["x_hydrophobic_anchor"] >= 6:
        reasons.append("소수성 흡착")
    if f["x_electrostatic_adsorption"] >= 0.5:
        reasons.append("정전기적 흡착 (반대 전하 표면)")
    if f["d_is_polymer"] and f["d_log_mw"] > 3.5:
        reasons.append("고분자 다점 흡착")
    if f["x_electrostatic_stab"] >= 0.8:
        reasons.append("전기이중층 반발 안정화")
    if f["x_steric_stab"] >= 0.5:
        reasons.append("입체(steric) 안정화")
    if f["x_hlb_mismatch"] <= 4:
        reasons.append(f"HLB {f['d_hlb']:.0f} ≈ 용매 적합값 {f['x_hlb_target']:.0f}")
    elif f["x_hlb_mismatch"] >= 10:
        reasons.append(f"⚠ HLB 불일치 ({f['d_hlb']:.0f} vs {f['x_hlb_target']:.0f})")
    if f["x_aromatic_solvent_competition"] >= 8:
        reasons.append("⚠ 방향족 용매와 흡착 경쟁")
    return " · ".join(reasons) if reasons else "뚜렷한 흡착/안정화 기작 없음"


def recommend(model: DispersionModel, particle: dict, solvent: dict, cond: dict,
              candidates: list[Dispersant] | None = None, ratios=DEFAULT_RATIOS,
              exploration: float = 0.0, commercial_only: bool = False, max_sa: float | None = None,
              top: int | None = 20) -> pd.DataFrame:
    """Score every candidate at every dosing ratio and keep the best ratio per candidate.

    exploration > 0 ranks by an upper confidence bound (mean + k*std): useful for
    picking the next experiments in an active-learning loop.
    """
    candidates = candidates if candidates is not None else candidate_pool()
    if commercial_only:
        candidates = [c for c in candidates if c.commercial]
    rows, meta = [], []
    for c in candidates:
        for r in ratios:
            rows.append({"particle": particle, "solvent": solvent, "smiles": c.smiles, "mw": c.mw,
                         "is_polymer": c.is_polymer, "cond": {**cond, "dispersant_ratio": r}})
            meta.append((c, r))
    if not rows:
        return pd.DataFrame()
    X = build_feature_frame(rows)
    P = model.predict(X)
    P["score"] = P["stability_30d_mean"] + exploration * P["stability_30d_std"]
    P["_i"] = range(len(P))
    best = P.loc[P.groupby(np.array([id(m[0]) for m in meta]))["score"].idxmax()]

    out = []
    for _, b in best.iterrows():
        c, r = meta[int(b["_i"])]
        dfeat = dispersant_descriptors(c.smiles, c.mw, c.is_polymer)
        f = system_features(particle, solvent, dfeat, {**cond, "dispersant_ratio": r})
        sa = None if c.is_polymer else sa_score(c.smiles)
        if max_sa is not None and sa is not None and sa > max_sa:
            continue
        out.append({
            "id": c.id, "name": c.name, "source": c.source, "class": c.dispersant_class,
            "smiles": c.smiles, "commercial": bool(c.commercial),
            "best_ratio": r,
            "stability": b["stability_30d_mean"], "stability_std": b["stability_30d_std"],
            "d50_nm": b.get("d50_nm_mean"), "zeta_mv": b.get("zeta_mv_mean"),
            "confidence": b["confidence"], "novelty": b["novelty"], "score": b["score"],
            "hlb": dfeat["d_hlb"], "sa_score": sa, "mechanism": explain(f), "notes": c.notes,
        })
    df = pd.DataFrame(out).sort_values("score", ascending=False).reset_index(drop=True)
    df.index = df.index + 1
    return df.head(top) if top else df


def dose_response(model: DispersionModel, particle: dict, solvent: dict, cond: dict,
                  d: Dispersant, ratios=None) -> pd.DataFrame:
    """Predicted stability vs. dispersant:particle ratio for one dispersant."""
    ratios = ratios if ratios is not None else np.round(np.logspace(-1.3, 1, 25), 3)
    rows = [{"particle": particle, "solvent": solvent, "smiles": d.smiles, "mw": d.mw,
             "is_polymer": d.is_polymer, "cond": {**cond, "dispersant_ratio": float(r)}} for r in ratios]
    P = model.predict(build_feature_frame(rows))
    P.insert(0, "ratio", ratios)
    return P


def solvent_hint(solvent: dict) -> str:
    return f"권장 HLB ≈ {target_hlb(solvent):.0f}"
