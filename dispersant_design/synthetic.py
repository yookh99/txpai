"""SYNTHETIC data generator (physics-inspired toy oracle).

!!! The numbers produced here are NOT real measurements. !!!
They exist only so the full pipeline (featurise -> train -> screen -> UI) can run
before a real dispersion database is built. Replace with measured data
(see data/measurements_template.csv) as soon as it is available.

The oracle encodes textbook dispersion mechanisms plus hidden, non-linear terms
(optimum dosing, bridging flocculation of long polymers, salt-free assumptions)
and noise, so the learned model is not a trivial copy of the features.
"""
from __future__ import annotations

import math

import numpy as np
import pandas as pd

from .catalog import load_dispersants, load_particles, load_solvents
from .features import dispersant_descriptors, system_features, tail_solvation
from .generate import generate_library


def oracle(f: dict, rng: np.random.Generator | None = None) -> dict:
    """Toy ground truth: stability (0-1), d50 (nm), zeta (mV) from a feature dict."""
    noise = rng.normal if rng is not None else (lambda loc=0, scale=1: 0.0)

    # 1) adsorption of the anchor on the particle surface
    affinity = (
        0.25 * f["x_pi_anchor"] ** 0.8
        + 0.12 * f["x_hydrophobic_anchor"]
        + 0.6 * f["x_polar_anchor"]
        + 1.2 * f["x_electrostatic_adsorption"]
        - 0.5 * min(f["x_electrostatic_repulsion"], 2.0)
        + 1.0 * f["p_is_oxide"] * (f["d_hydroxyl"] >= 2) * (f["d_frac_arom"] > 0.2)  # catechol-like
        + f["p_is_oxide"] * min(f["d_strong_anion"] + f["d_weak_anion"], 3) * (0.4 + 0.6 * (f["x_particle_charge"] > 0))
        - 0.15 * f["x_aromatic_solvent_competition"]
    )
    # polymers amplify whatever affinity they have through multi-point attachment
    multipoint = 1 + f["d_is_polymer"] * 0.35 * max(f["d_log_mw"] - 3.0, 0)
    adsorption = max(affinity, 0) * multipoint + 0.2 * f["d_is_polymer"]
    adsorbed = 1 - math.exp(-max(adsorption, 0) / 1.2)

    # 2) stabilisation once adsorbed (needs a well-solvated tail)
    solv = tail_solvation(f["d_hlb"], f["x_hlb_target"])
    stab = 1.6 * min(f["x_electrostatic_stab"], 2.0) + 1.4 * min(f["x_steric_stab"], 2.0)
    stab_eff = (1 - math.exp(-stab)) * solv

    # 3) dosing: optimum ratio, depletion at overdose, bridging for long polymers
    r = 10 ** f["c_log_ratio"]
    r_opt = 0.4 if f["d_is_polymer"] else 1.5
    dose = math.exp(-(math.log(r / r_opt)) ** 2 / (2 * 1.0 ** 2))
    bridging = 0.8 * f["d_is_polymer"] * max(f["d_log_mw"] - 4.5, 0) * (r < 0.15)

    intrinsic = math.exp(-f["x_ra_particle_solvent"] / 6.0)  # e.g. CNT in NMP disperses alone
    z = (-2.6 + 5.5 * adsorbed * stab_eff * dose + 3.0 * intrinsic
         - 0.3 * math.log10(f["c_wt_pct"] + 0.1) - 0.006 * f["p_hamaker"] * (1 - adsorbed)
         + 0.4 * (f["c_log_sonication"] - 2.7) - bridging)
    stability = 1 / (1 + math.exp(-z)) + noise(0, 0.04)
    stability = float(np.clip(stability, 0, 1))

    d50 = (max(f["p_log_size"], 1.0) * 60 + 4000 * (1 - stability) ** 2) * math.exp(noise(0, 0.15))
    zeta = (25 * f["x_particle_charge"] * (1 - adsorbed)
            + 22 * f["x_disp_charge"] * adsorbed) * min(f["s_dielectric"] / 80, 1) + noise(0, 4)
    zeta = float(np.clip(zeta, -80, 80))
    return {"stability_30d": stability, "d50_nm": float(d50), "zeta_mv": zeta}


def make_synthetic_dataset(n: int = 4000, seed: int = 0, generated_fraction: float = 0.4) -> pd.DataFrame:
    """Sample random formulations and label them with the toy oracle.

    Only `generated_fraction` of the generated library is used for training,
    so the rest stays unseen and exercises the novelty/uncertainty estimate.
    """
    rng = np.random.default_rng(seed)
    particles = list(load_particles().values())
    solvents = list(load_solvents().values())
    catalog = list(load_dispersants().values())
    gen = list(generate_library())
    rng.shuffle(gen)
    pool = catalog + gen[: int(len(gen) * generated_fraction)]

    rows = []
    for i in range(n):
        p = particles[rng.integers(len(particles))]
        s = solvents[rng.integers(len(solvents))]
        d = pool[rng.integers(len(pool))]
        cond = {
            "particle_wt_pct": float(np.round(10 ** rng.uniform(-1, 0.7), 3)),
            "dispersant_ratio": float(np.round(10 ** rng.uniform(-1.3, 1), 3)),
            "ph": float(np.round(rng.uniform(3, 11), 1)) if s.protic else 7.0,
            "sonication_j_per_ml": float(np.round(10 ** rng.uniform(2, 3.5))),
        }
        dfeat = dispersant_descriptors(d.smiles, d.mw, d.is_polymer)
        f = system_features(p.to_dict(), s.to_dict(), dfeat, cond)
        y = oracle(f, rng)
        rows.append({
            "record_id": f"SYN-{i:05d}", "source": "synthetic-oracle",
            "particle_id": p.id, "solvent_id": s.id, "dispersant_id": d.id,
            "dispersant_smiles": d.smiles, "dispersant_mw": d.mw, "dispersant_is_polymer": d.is_polymer,
            **cond, "temperature_c": 25.0, **y,
        })
    return pd.DataFrame(rows)
