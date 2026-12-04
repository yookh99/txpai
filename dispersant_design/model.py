"""Forward model: (particle, solvent, dispersant, conditions) -> properties + uncertainty.

Plays the role AlphaFold plays in protein design: a scorer that tells the
generator how good a candidate is, together with a confidence estimate
(analogous to pLDDT) that combines
  * ensemble disagreement (epistemic uncertainty), and
  * novelty: distance of the dispersant / particle-solvent pair from the training data.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field
from pathlib import Path

import joblib
import numpy as np
import pandas as pd
from scipy.stats import spearmanr
from sklearn.ensemble import HistGradientBoostingRegressor
from sklearn.metrics import mean_absolute_error, r2_score
from sklearn.model_selection import GroupKFold
from sklearn.neighbors import NearestNeighbors
from sklearn.preprocessing import StandardScaler

from .catalog import load_dispersants, load_particles, load_solvents
from .features import (ALL_FEATURES, DISPERSANT_FEATURES, PARTICLE_FEATURES, SOLVENT_FEATURES,
                       build_feature_frame)
from .schema import TARGETS

ENV_FEATURES = PARTICLE_FEATURES + SOLVENT_FEATURES


def resolve_rows(df: pd.DataFrame, particles: dict | None = None, solvents: dict | None = None) -> list[dict]:
    """Turn a measurement table into featuriser input rows (looks up catalogs)."""
    particles = particles or {k: v.to_dict() for k, v in load_particles().items()}
    solvents = solvents or {k: v.to_dict() for k, v in load_solvents().items()}
    disp = load_dispersants()
    rows = []
    for r in df.to_dict("records"):
        did = r.get("dispersant_id")
        cat = disp.get(did) if isinstance(did, str) else None
        smiles = r.get("dispersant_smiles")
        if not isinstance(smiles, str) or not smiles.strip():
            smiles = cat.smiles
        mw = r.get("dispersant_mw")
        if mw is None or (isinstance(mw, float) and math.isnan(mw)):
            mw = cat.mw if cat else None
        poly = r.get("dispersant_is_polymer")
        if poly is None or (isinstance(poly, float) and math.isnan(poly)):
            poly = cat.is_polymer if cat else 0
        ph = r.get("ph")
        rows.append({
            "particle": particles[r["particle_id"]], "solvent": solvents[r["solvent_id"]],
            "smiles": smiles, "mw": mw, "is_polymer": int(poly),
            "cond": {
                "particle_wt_pct": r["particle_wt_pct"], "dispersant_ratio": r["dispersant_ratio"],
                "ph": 7.0 if ph is None or (isinstance(ph, float) and math.isnan(ph)) else ph,
                "sonication_j_per_ml": r.get("sonication_j_per_ml", 500) or 500,
            },
        })
    return rows


@dataclass
class DispersionModel:
    n_members: int = 8
    seed: int = 0
    members: dict = field(default_factory=dict)          # target -> list of regressors
    residual_std: dict = field(default_factory=dict)     # target -> irreducible noise estimate
    novelty: dict = field(default_factory=dict)          # scalers / NN indices
    trained_on: int = 0
    data_source: str = ""

    # ------------------------------------------------------------------ training
    def fit(self, df: pd.DataFrame, X: pd.DataFrame | None = None) -> "DispersionModel":
        X = build_feature_frame(resolve_rows(df)) if X is None else X
        rng = np.random.default_rng(self.seed)
        for target in TARGETS:
            if target not in df.columns:
                continue
            mask = df[target].notna().to_numpy()
            if mask.sum() < 20:
                continue
            Xt, yt = X[mask].to_numpy(), df.loc[mask, target].to_numpy(dtype=float)
            ms = []
            oob_sum, oob_cnt = np.zeros(len(yt)), np.zeros(len(yt))
            for k in range(self.n_members):
                idx = rng.integers(0, len(yt), len(yt))
                m = HistGradientBoostingRegressor(max_iter=300, learning_rate=0.06, max_leaf_nodes=31,
                                                  min_samples_leaf=10, l2_regularization=0.1,
                                                  random_state=self.seed + k)
                m.fit(Xt[idx], yt[idx])
                ms.append(m)
                oob = np.setdiff1d(np.arange(len(yt)), idx)
                oob_sum[oob] += m.predict(Xt[oob])
                oob_cnt[oob] += 1
            self.members[target] = ms
            # out-of-bag residuals -> honest estimate of the irreducible (aleatoric) error
            has = oob_cnt > 0
            self.residual_std[target] = float(np.std(yt[has] - oob_sum[has] / oob_cnt[has]))
        self._fit_novelty(X)
        self.trained_on = len(df)
        return self

    def _fit_novelty(self, X: pd.DataFrame) -> None:
        for name, cols in (("dispersant", DISPERSANT_FEATURES), ("environment", ENV_FEATURES)):
            uniq = X[cols].drop_duplicates().to_numpy()
            scaler = StandardScaler().fit(uniq)
            Z = scaler.transform(uniq)
            nn = NearestNeighbors(n_neighbors=min(2, len(Z))).fit(Z)
            d, _ = nn.kneighbors(Z)
            ref = float(np.median(d[:, -1])) if len(Z) > 1 else 1.0
            self.novelty[name] = {"cols": cols, "scaler": scaler, "nn": nn, "ref": max(ref, 1e-6)}

    # ---------------------------------------------------------------- inference
    def novelty_ratio(self, X: pd.DataFrame) -> np.ndarray:
        """Distance to the nearest training example / typical spacing (1 = in-distribution)."""
        ratios = []
        for v in self.novelty.values():
            d, _ = v["nn"].kneighbors(v["scaler"].transform(X[v["cols"]].to_numpy()), n_neighbors=1)
            ratios.append(d[:, 0] / v["ref"])
        return np.max(ratios, axis=0)

    def predict(self, X: pd.DataFrame) -> pd.DataFrame:
        X = X[ALL_FEATURES]
        out = pd.DataFrame(index=X.index)
        nov = self.novelty_ratio(X)
        extra = np.clip(nov - 1.0, 0, None)
        for target, ms in self.members.items():
            preds = np.stack([m.predict(X.to_numpy()) for m in ms])
            mean, ens_std = preds.mean(0), preds.std(0)
            scale = {"stability_30d": 0.06, "d50_nm": 250.0, "zeta_mv": 6.0}.get(target, 0.0)
            epistemic = np.sqrt(ens_std ** 2 + (scale * extra) ** 2)   # what more data would fix
            total = np.sqrt(epistemic ** 2 + self.residual_std.get(target, 0.0) ** 2)
            if target == "stability_30d":
                mean = np.clip(mean, 0, 1)
                out["stability_30d_epistemic"] = epistemic
            out[f"{target}_mean"] = mean
            out[f"{target}_std"] = total
        out["novelty"] = nov
        if "stability_30d_epistemic" in out:
            # pLDDT-like 0-100 score: high = model has seen similar systems and its members agree
            out["confidence"] = 100 * np.exp(-out["stability_30d_epistemic"] / 0.08) * np.exp(-extra / 3.0)
        return out

    # ---------------------------------------------------------------- persistence
    def save(self, path: str | Path) -> None:
        Path(path).parent.mkdir(parents=True, exist_ok=True)
        joblib.dump(self, path)

    @staticmethod
    def load(path: str | Path) -> "DispersionModel":
        return joblib.load(path)


def cross_validate(df: pd.DataFrame, group_col: str = "dispersant_id", n_splits: int = 5,
                   n_members: int = 4, seed: int = 0) -> tuple[dict, pd.DataFrame]:
    """Grouped CV (unseen dispersants / particles), like a blind CASP-style test."""
    X = build_feature_frame(resolve_rows(df))
    groups = df[group_col].fillna(df.get("dispersant_smiles", "")).astype(str).to_numpy()
    n_splits = min(n_splits, len(set(groups)))
    oof = pd.DataFrame(index=df.index)
    for tr, te in GroupKFold(n_splits=n_splits).split(X, groups=groups):
        m = DispersionModel(n_members=n_members, seed=seed).fit(df.iloc[tr], X.iloc[tr])
        p = m.predict(X.iloc[te])
        for c in p.columns:
            oof.loc[df.index[te], c] = p[c].to_numpy()
    metrics = {}
    for target in TARGETS:
        col = f"{target}_mean"
        if col not in oof or target not in df:
            continue
        mask = df[target].notna() & oof[col].notna()
        y, yhat, sd = df.loc[mask, target], oof.loc[mask, col], oof.loc[mask, f"{target}_std"]
        metrics[target] = {
            "n": int(mask.sum()),
            "MAE": float(mean_absolute_error(y, yhat)),
            "R2": float(r2_score(y, yhat)),
            "Spearman": float(spearmanr(y, yhat).statistic),
            "coverage_2sigma": float(np.mean(np.abs(y - yhat) <= 2 * np.sqrt(sd ** 2 + 1e-12))),
        }
    return metrics, oof
