"""Data schema for the dispersant design model.

Three entities make up a dispersion system (the "triplet"):
  Particle  - what is being dispersed (e.g. CNT)
  Solvent   - the continuous phase (e.g. water)
  Dispersant- the molecule that adsorbs on the particle and stabilises it

A Measurement ties a triplet + process conditions to measured outcomes.
"""
from __future__ import annotations

from dataclasses import asdict, dataclass, field

import pandas as pd


@dataclass
class Particle:
    id: str
    name: str
    material_class: str          # carbon | oxide | metal | ...
    sp2_fraction: float          # 0..1, graphitic surface fraction (pi-pi adsorption sites)
    size_nm: float               # characteristic size (diameter for tubes, lateral size for sheets)
    aspect_ratio: float
    o_c_ratio: float             # surface oxidation (O/C)
    isoelectric_ph: float        # pH of zero surface charge
    hamaker_zj: float            # Hamaker constant (zJ) - van der Waals attraction strength
    hsp_d: float                 # Hansen solubility parameters (MPa^0.5)
    hsp_p: float
    hsp_h: float
    notes: str = ""

    def to_dict(self) -> dict:
        return asdict(self)


@dataclass
class Solvent:
    id: str
    name: str
    hsp_d: float
    hsp_p: float
    hsp_h: float
    dielectric: float
    viscosity_cp: float
    surface_tension_mn_m: float
    protic: int

    def to_dict(self) -> dict:
        return asdict(self)


@dataclass
class Dispersant:
    id: str
    name: str
    smiles: str                  # small molecule, or representative oligomer for polymers
    dispersant_class: str = "custom"
    is_polymer: int = 0
    mw: float | None = None      # nominal molecular weight (g/mol); for polymers the real chain MW
    commercial: int = 0
    notes: str = ""
    source: str = "catalog"      # catalog | generated | custom

    def to_dict(self) -> dict:
        return asdict(self)


@dataclass
class Conditions:
    particle_wt_pct: float = 1.0       # particle loading in the dispersion
    dispersant_ratio: float = 1.0      # dispersant : particle mass ratio
    ph: float = 7.0
    sonication_j_per_ml: float = 500.0
    temperature_c: float = 25.0

    def to_dict(self) -> dict:
        return asdict(self)


# Measured targets the forward model predicts.
TARGETS: dict[str, str] = {
    "stability_30d": "Absorbance (UV-Vis) retained after 30 days, 0-1",
    "d50_nm": "Median agglomerate size (nm)",
    "zeta_mv": "Zeta potential (mV)",
}

MEASUREMENT_COLUMNS = [
    "record_id", "source", "particle_id", "solvent_id", "dispersant_id", "dispersant_smiles",
    "particle_wt_pct", "dispersant_ratio", "sonication_j_per_ml", "temperature_c", "ph",
    "stability_30d", "d50_nm", "zeta_mv", "viscosity_cp", "notes",
]
REQUIRED_COLUMNS = ["particle_id", "solvent_id", "particle_wt_pct", "dispersant_ratio"]


@dataclass
class ValidationReport:
    errors: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)

    @property
    def ok(self) -> bool:
        return not self.errors


def validate_measurements(df: pd.DataFrame, particle_ids: set[str], solvent_ids: set[str],
                          dispersant_ids: set[str]) -> ValidationReport:
    """Check a measurement table against the schema and the catalogs."""
    rep = ValidationReport()
    missing = [c for c in REQUIRED_COLUMNS if c not in df.columns]
    if missing:
        rep.errors.append(f"필수 컬럼 누락: {missing}")
        return rep
    if not any(t in df.columns for t in TARGETS):
        rep.errors.append(f"측정값 컬럼이 하나도 없습니다: {list(TARGETS)}")
    if "dispersant_id" not in df.columns and "dispersant_smiles" not in df.columns:
        rep.errors.append("dispersant_id 또는 dispersant_smiles 컬럼이 필요합니다")
        return rep

    for i, row in df.iterrows():
        tag = f"row {i + 2}"
        if row["particle_id"] not in particle_ids:
            rep.errors.append(f"{tag}: 알 수 없는 particle_id '{row['particle_id']}'")
        if row["solvent_id"] not in solvent_ids:
            rep.errors.append(f"{tag}: 알 수 없는 solvent_id '{row['solvent_id']}'")
        did = row.get("dispersant_id")
        smi = row.get("dispersant_smiles")
        has_id = isinstance(did, str) and did.strip() != ""
        has_smi = isinstance(smi, str) and smi.strip() != ""
        if not has_smi and (not has_id or did not in dispersant_ids):
            rep.errors.append(f"{tag}: 카탈로그에 없는 dispersant_id '{did}' (dispersant_smiles 필요)")
        if "stability_30d" in df.columns and pd.notna(row.get("stability_30d")):
            if not 0 <= float(row["stability_30d"]) <= 1:
                rep.errors.append(f"{tag}: stability_30d는 0~1 범위여야 합니다")
        if float(row["dispersant_ratio"]) < 0:
            rep.errors.append(f"{tag}: dispersant_ratio는 0 이상이어야 합니다")
    targets_present = [t for t in TARGETS if t in df.columns]
    if targets_present and df[targets_present].isna().all(axis=1).any():
        rep.warnings.append("측정값이 모두 비어 있는 행이 있습니다 (학습에서 제외됨)")
    return rep
