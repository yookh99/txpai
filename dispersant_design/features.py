"""Featurisation of the (particle, solvent, dispersant, conditions) system.

Mirrors the AlphaFold idea of combining per-entity ("single") representations
with explicit pairwise ("pair") representations:

  single features : dispersant descriptors, particle descriptors, solvent descriptors
  pair features   : dispersant<->particle (adsorption), dispersant<->solvent (solvation),
                    particle<->solvent (intrinsic dispersibility)

The pair features encode physical prior knowledge of how dispersants work:
anchor adsorption (pi-pi, hydrophobic, electrostatic) + stabilisation
(electrostatic double layer, steric) + solvation of the tail.
"""
from __future__ import annotations

import math
from functools import lru_cache

import numpy as np
import pandas as pd
from rdkit import Chem, RDLogger
from rdkit.Chem import Crippen, Descriptors, rdMolDescriptors

RDLogger.DisableLog("rdApp.*")

_SMARTS = {
    "sulfonate": "[SX4](=O)(=O)[O-,OX2H1]",
    "sulfate": "[OX2][SX4](=O)(=O)[O-,OX2H1]",
    "carboxyl": "[CX3](=O)[O-,OX2H1]",
    "phosphonate": "[PX4](=O)([O-,OX2H1])",
    "quat_n": "[NX4+]",
    "amine": "[NX3;H2,H1,H0;!$(N-C=O);!$(N-a);!$(N-S)]",
    "hydroxyl": "[OX2H1][CX4,c]",
    "ester": "[CX3](=O)[OX2][#6]",
    "amide": "[CX3](=O)[NX3]",
    "eo_ch2": "[CH2;$([CH2][OX2]);$([CH2][CH2][OX2])]",
    "hydrophobic_c": "[#6;!R;!a;!$([#6]~[!#6])]",
    "aliphatic_ring_c": "[#6;R;!a]",
}
_PATTERNS = {k: Chem.MolFromSmarts(v) for k, v in _SMARTS.items()}

DISPERSANT_FEATURES = [
    "d_log_mw", "d_is_polymer", "d_heavy_atoms", "d_logp", "d_tpsa", "d_hbd", "d_hba",
    "d_arom_rings", "d_largest_arom", "d_frac_arom", "d_hydrophobic_c", "d_aliph_ring_c",
    "d_eo_units", "d_strong_anion", "d_weak_anion", "d_cation", "d_amine", "d_hydroxyl",
    "d_hlb", "d_formal_charge",
]
PARTICLE_FEATURES = [
    "p_sp2", "p_log_size", "p_log_aspect", "p_oc", "p_iep", "p_hamaker", "p_is_oxide",
    "p_hsp_d", "p_hsp_p", "p_hsp_h",
]
SOLVENT_FEATURES = [
    "s_hsp_d", "s_hsp_p", "s_hsp_h", "s_dielectric", "s_log_visc", "s_surface_tension", "s_protic",
]
CONDITION_FEATURES = ["c_wt_pct", "c_log_ratio", "c_ph", "c_log_sonication"]
PAIR_FEATURES = [
    "x_ra_particle_solvent", "x_particle_charge", "x_disp_charge", "x_pi_anchor",
    "x_hydrophobic_anchor", "x_polar_anchor", "x_electrostatic_adsorption", "x_electrostatic_repulsion",
    "x_electrostatic_stab",
    "x_steric_stab", "x_hlb_target", "x_hlb_mismatch", "x_hlb_delta", "x_logp_polarity",
    "x_aromatic_solvent_competition", "x_coverage",
]
ALL_FEATURES = (DISPERSANT_FEATURES + PARTICLE_FEATURES + SOLVENT_FEATURES
                + CONDITION_FEATURES + PAIR_FEATURES)


def parse_smiles(smiles: str) -> Chem.Mol | None:
    if not isinstance(smiles, str) or not smiles.strip():
        return None
    return Chem.MolFromSmiles(smiles.strip())


def _main_fragment(mol: Chem.Mol) -> Chem.Mol:
    """Drop counter-ions (Na+, Br- ...) and keep the largest fragment."""
    frags = Chem.GetMolFrags(mol, asMols=True)
    return max(frags, key=lambda m: m.GetNumHeavyAtoms())


def _largest_aromatic_system(mol: Chem.Mol) -> int:
    rings = [set(r) for r in mol.GetRingInfo().AtomRings()
             if all(mol.GetAtomWithIdx(i).GetIsAromatic() for i in r)]
    systems: list[set[int]] = []
    for r in rings:
        merged = [s for s in systems if s & r]
        for s in merged:
            systems.remove(s)
            r = r | s
        systems.append(r)
    return max((len(s) for s in systems), default=0)


def _count(mol: Chem.Mol, key: str) -> int:
    return len(mol.GetSubstructMatches(_PATTERNS[key]))


def estimate_hlb(m: Chem.Mol, counts: dict) -> float:
    """Approximate HLB: Griffin mass fraction of hydrophilic groups + bonus for ionic heads.

    Griffin (20 * M_hydrophilic / M) works well for ethoxylates; ionic groups are far
    more hydrophilic than their mass suggests, so they receive a fixed bonus.
    Typical values: Triton X-100 ~13, Brij 58 ~16, SDBS ~15, oleic acid ~3.
    """
    hyd_mass = (44.05 * counts["eo_units"] + 17.0 * counts["hydroxyl"]
                + 45.0 * counts["carboxylic_acid"] + 44.0 * counts["carboxylate"]
                + 80.0 * counts["sulfonate"] + 16.0 * counts["sulfate"] + 79.0 * counts["phosphonate"]
                + 43.0 * counts["amide"] + 44.0 * counts["ester"] + 16.0 * counts["amine"]
                + 58.0 * counts["quat_n"])
    total = Descriptors.MolWt(m)
    n_strong = counts["sulfonate"] + counts["quat_n"] + counts["phosphonate"]
    ionic_bonus = 0.0
    for k in range(n_strong + counts["carboxylate"]):
        ionic_bonus += (10.0 if k < n_strong else 9.0) * (0.4 ** k)
    ionic_bonus += 2.0 * counts["carboxylic_acid"] + (min(1.5 * counts["amide"], 6.0) if counts["amide"] >= 3 else 0.0)
    return float(np.clip(20.0 * min(hyd_mass / total, 1.0) + ionic_bonus, 0, 40))


@lru_cache(maxsize=20000)
def dispersant_descriptors(smiles: str, mw: float | None = None, is_polymer: int = 0) -> dict:
    """Single-entity descriptors for a dispersant (cached by SMILES)."""
    mol = parse_smiles(smiles)
    if mol is None:
        raise ValueError(f"잘못된 SMILES: {smiles}")
    full_charge = sum(a.GetFormalCharge() for a in _main_fragment(mol).GetAtoms())
    m = _main_fragment(mol)
    carboxyl = m.GetSubstructMatches(_PATTERNS["carboxyl"])
    carboxylate = sum(1 for match in carboxyl
                      if any(m.GetAtomWithIdx(i).GetFormalCharge() < 0 for i in match))
    counts = {
        "sulfonate": _count(m, "sulfonate"),
        "sulfate": _count(m, "sulfate"),
        "carboxylate": carboxylate,
        "carboxylic_acid": len(carboxyl) - carboxylate,
        "phosphonate": _count(m, "phosphonate"),
        "quat_n": _count(m, "quat_n"),
        "amine": _count(m, "amine"),
        "hydroxyl": _count(m, "hydroxyl"),
        "ester": _count(m, "ester"),
        "amide": _count(m, "amide"),
        "eo_units": _count(m, "eo_ch2") / 2.0,
    }
    heavy = m.GetNumHeavyAtoms()
    n_arom = sum(1 for a in m.GetAtoms() if a.GetIsAromatic())
    frag_mw = Descriptors.MolWt(m)
    eff_mw = float(mw) if mw and mw > 0 else frag_mw
    return {
        "d_log_mw": math.log10(eff_mw),
        "d_is_polymer": int(is_polymer),
        "d_heavy_atoms": heavy,
        "d_logp": Crippen.MolLogP(m),
        "d_tpsa": rdMolDescriptors.CalcTPSA(m),
        "d_hbd": rdMolDescriptors.CalcNumHBD(m),
        "d_hba": rdMolDescriptors.CalcNumHBA(m),
        "d_arom_rings": rdMolDescriptors.CalcNumAromaticRings(m),
        "d_largest_arom": _largest_aromatic_system(m),
        "d_frac_arom": n_arom / max(heavy, 1),
        "d_hydrophobic_c": _count(m, "hydrophobic_c"),
        "d_aliph_ring_c": _count(m, "aliphatic_ring_c"),
        "d_eo_units": counts["eo_units"],
        "d_strong_anion": counts["sulfonate"] + counts["phosphonate"],
        "d_weak_anion": len(carboxyl),
        "d_cation": counts["quat_n"],
        "d_amine": counts["amine"],
        "d_hydroxyl": counts["hydroxyl"],
        "d_hlb": estimate_hlb(m, counts),
        "d_formal_charge": full_charge,
        "_frag_mw": frag_mw,
    }


def _sigmoid(x: float) -> float:
    return 1.0 / (1.0 + math.exp(-x))


def hansen_distance(a: dict, b: dict, pa: str = "hsp_", pb: str = "hsp_") -> float:
    return math.sqrt(4 * (a[pa + "d"] - b[pb + "d"]) ** 2
                     + (a[pa + "p"] - b[pb + "p"]) ** 2
                     + (a[pa + "h"] - b[pb + "h"]) ** 2)


def target_hlb(solvent: dict) -> float:
    """HLB that best matches the solvent polarity (~14 for water, ~3 for toluene)."""
    polarity = (solvent["hsp_p"] + solvent["hsp_h"]) / 58.3
    return 2.0 + 12.0 * polarity


def tail_solvation(hlb: float, tgt: float) -> float:
    """How well the solvent solvates the dispersant tail (1 good .. 0 poor).

    Too lipophilic is penalised hard. Too hydrophilic is tolerated in polar solvents
    (a charged/ethoxylated tail is still solvated by water) but not in nonpolar ones.
    """
    hydrophilic_tolerance = 8.0 + 22.0 * max(tgt - 2.0, 0) / 12.0
    return max(1.0 - max(tgt - hlb, 0) / 14.0 - max(hlb - tgt, 0) / hydrophilic_tolerance, 0.0)


def system_features(particle: dict, solvent: dict, dfeat: dict, cond: dict) -> dict:
    """Full feature vector for one formulation."""
    ph = float(cond.get("ph", 7.0)) if solvent["protic"] else 7.0
    ratio = max(float(cond["dispersant_ratio"]), 1e-3)
    sp2 = particle["sp2_fraction"]
    is_oxide = 1 if particle["material_class"] == "oxide" else 0

    # surface charge sign of the particle (+ below IEP, - above), scaled by solvent polarity
    dielec_f = min(solvent["dielectric"] / 80.0, 1.0)
    p_charge = -math.tanh((ph - particle["isoelectric_ph"]) / 1.5) * (0.3 + 0.7 * particle["o_c_ratio"] / 0.45
                                                                    if not is_oxide else 1.0)
    # effective (ionised) charge of the dispersant
    # weak acids/bases barely ionise in aprotic solvents
    ionise = 1.0 if solvent["protic"] else 0.2
    d_charge = (dfeat["d_cation"] + ionise * dfeat["d_amine"] * _sigmoid(9.5 - ph)
                - dfeat["d_strong_anion"] - ionise * dfeat["d_weak_anion"] * _sigmoid(ph - 4.5))
    d_charge = max(min(d_charge, 4), -4)

    tgt = target_hlb(solvent)
    hlb_mismatch = abs(dfeat["d_hlb"] - tgt)
    polarity = (solvent["hsp_p"] + solvent["hsp_h"]) / 58.3
    solvent_aromatic = 1.0 if solvent["hsp_p"] < 3 and solvent["hsp_h"] < 3 else 0.0

    feats = {k: v for k, v in dfeat.items() if not k.startswith("_")}
    feats.update({
        "p_sp2": sp2,
        "p_log_size": math.log10(particle["size_nm"]),
        "p_log_aspect": math.log10(max(particle["aspect_ratio"], 1)),
        "p_oc": particle["o_c_ratio"],
        "p_iep": particle["isoelectric_ph"],
        "p_hamaker": particle["hamaker_zj"],
        "p_is_oxide": is_oxide,
        "p_hsp_d": particle["hsp_d"], "p_hsp_p": particle["hsp_p"], "p_hsp_h": particle["hsp_h"],
        "s_hsp_d": solvent["hsp_d"], "s_hsp_p": solvent["hsp_p"], "s_hsp_h": solvent["hsp_h"],
        "s_dielectric": solvent["dielectric"],
        "s_log_visc": math.log10(solvent["viscosity_cp"]),
        "s_surface_tension": solvent["surface_tension_mn_m"],
        "s_protic": int(solvent["protic"]),
        "c_wt_pct": float(cond["particle_wt_pct"]),
        "c_log_ratio": math.log10(ratio),
        "c_ph": ph,
        "c_log_sonication": math.log10(max(float(cond.get("sonication_j_per_ml", 500)), 1)),
        # ---- pair features (physical priors) ----
        "x_ra_particle_solvent": hansen_distance(particle, solvent),
        "x_particle_charge": p_charge,
        "x_disp_charge": d_charge,
        "x_pi_anchor": min(dfeat["d_largest_arom"], 16) * sp2,
        "x_hydrophobic_anchor": (dfeat["d_hydrophobic_c"] + 0.5 * dfeat["d_aliph_ring_c"]) * sp2 * polarity,
        "x_electrostatic_adsorption": max(-p_charge * d_charge, 0) * dielec_f,
        "x_electrostatic_repulsion": max(p_charge * d_charge, 0) * dielec_f,
        "x_electrostatic_stab": abs(d_charge) * dielec_f,
        "x_polar_anchor": (1 - polarity) * min(dfeat["d_weak_anion"] + dfeat["d_strong_anion"] + dfeat["d_amine"]
                                               + dfeat["d_cation"] + dfeat["d_hydroxyl"] / 2, 3)
                          * (min(particle["o_c_ratio"] / 0.1, 1.0) + is_oxide),
        "x_steric_stab": (dfeat["d_eo_units"] / 10.0 + dfeat["d_is_polymer"] * max(dfeat["d_log_mw"] - 3, 0)
                          + (1 - polarity) * min(dfeat["d_hydrophobic_c"], 30) / 15.0)
                         * tail_solvation(dfeat["d_hlb"], tgt),
        "x_hlb_target": tgt,
        "x_hlb_mismatch": hlb_mismatch,
        "x_hlb_delta": dfeat["d_hlb"] - tgt,
        "x_logp_polarity": dfeat["d_logp"] * polarity,
        "x_aromatic_solvent_competition": solvent_aromatic * min(dfeat["d_largest_arom"], 16),
        "x_coverage": math.log10(ratio * 10 ** (3 - dfeat["d_log_mw"]) / max(particle["size_nm"], 1) * 10 + 1e-3),
    })
    return feats


def build_feature_frame(rows: list[dict]) -> pd.DataFrame:
    """rows: dicts with keys particle(dict), solvent(dict), smiles, mw, is_polymer, cond(dict)."""
    out = []
    for r in rows:
        dfeat = dispersant_descriptors(r["smiles"], r.get("mw"), int(r.get("is_polymer", 0)))
        out.append(system_features(r["particle"], r["solvent"], dfeat, r["cond"]))
    return pd.DataFrame(out, columns=ALL_FEATURES)


def dispersant_matrix(smiles_list: list[str], mws=None, polys=None) -> np.ndarray:
    """Dispersant-only descriptor matrix (used for novelty / out-of-distribution estimation)."""
    mws = mws if mws is not None else [None] * len(smiles_list)
    polys = polys if polys is not None else [0] * len(smiles_list)
    rows = [dispersant_descriptors(s, m, int(p)) for s, m, p in zip(smiles_list, mws, polys)]
    return np.array([[r[k] for k in DISPERSANT_FEATURES] for r in rows], dtype=float)
