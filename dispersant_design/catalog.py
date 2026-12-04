"""Load the particle / solvent / dispersant catalogs shipped with the package."""
from __future__ import annotations

from functools import lru_cache
from pathlib import Path

import pandas as pd

from .schema import Dispersant, Particle, Solvent

DATA_DIR = Path(__file__).parent / "data"


@lru_cache(maxsize=None)
def load_particles() -> dict[str, Particle]:
    df = pd.read_csv(DATA_DIR / "particles.csv").fillna("")
    return {r["id"]: Particle(**r) for r in df.to_dict("records")}


@lru_cache(maxsize=None)
def load_solvents() -> dict[str, Solvent]:
    df = pd.read_csv(DATA_DIR / "solvents.csv")
    return {r["id"]: Solvent(**r) for r in df.to_dict("records")}


@lru_cache(maxsize=None)
def load_dispersants() -> dict[str, Dispersant]:
    df = pd.read_csv(DATA_DIR / "dispersants.csv").fillna("")
    out = {}
    for r in df.to_dict("records"):
        out[r["id"]] = Dispersant(
            id=r["id"], name=r["name"], smiles=r["smiles"], dispersant_class=r["class"],
            is_polymer=int(r["is_polymer"]), mw=float(r["mw"]), commercial=int(r["commercial"]),
            notes=r["notes"], source="catalog",
        )
    return out
