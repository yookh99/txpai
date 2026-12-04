"""Candidate generator: anchor - linker - tail combinatorial design.

A dispersant is designed as
    [anchor] adsorbs on the particle  (pi-pi, hydrophobic, electrostatic, chelating)
    [linker] spacer
    [tail]   solvated by the solvent and provides electrostatic or steric repulsion

This is the first-stage generator (rule/fragment based). It can later be replaced
by a learned conditional generator (diffusion / RL / LLM) that is scored by the
same forward model - the way protein design pairs a generator with AlphaFold.
"""
from __future__ import annotations

import sys
from functools import lru_cache
from itertools import product

from rdkit import Chem, RDLogger
from rdkit.Chem import Descriptors, RDConfig

from .schema import Dispersant

RDLogger.DisableLog("rdApp.*")

sys.path.append(f"{RDConfig.RDContribDir}/SA_Score")
try:  # synthetic accessibility score (1 easy .. 10 hard)
    import sascorer  # type: ignore
except Exception:  # pragma: no cover
    sascorer = None


def _peg(n: int, attach: str = "[*:2]") -> str:
    return attach + "CCO" * n + "C"


ANCHORS = {  # name: (smiles with [*:1], description)
    "Pyrene": ("[*:1]c1ccc2ccc3cccc4ccc1c2c34", "강한 π-π 흡착 (탄소계)"),
    "Anthracene": ("[*:1]c1c2ccccc2cc2ccccc12", "π-π 흡착 (탄소계)"),
    "Naphthalene": ("[*:1]c1ccc2ccccc2c1", "중간 π-π 흡착"),
    "Biphenyl": ("[*:1]c1ccc(cc1)-c1ccccc1", "약한 π-π 흡착"),
    "Phenyl": ("[*:1]c1ccccc1", "약한 π-π 흡착"),
    "Dodecyl": ("[*:1]CCCCCCCCCCCC", "소수성 흡착"),
    "Catechol": ("[*:1]c1ccc(O)c(O)c1", "금속산화물 킬레이트 흡착"),
    "Phosphonate": ("[*:1]P(=O)(O)O", "금속산화물 흡착"),
    "Carboxyl": ("[*:1]C(=O)O", "금속산화물/양전하 표면 흡착"),
}
LINKERS = {
    "direct": None,
    "propyl": "[*:1]CCC[*:2]",
    "butanamide": "[*:1]CCCC(=O)N[*:2]",
}
TAILS = {
    "PEG4": (_peg(4), "입체 안정화 (짧은 PEG)"),
    "PEG8": (_peg(8), "입체 안정화"),
    "PEG12": (_peg(12), "입체 안정화 (긴 PEG)"),
    "Sulfonate": ("[*:2]CCS(=O)(=O)[O-].[Na+]", "정전기 안정화 (음이온)"),
    "Carboxylate": ("[*:2]CCC(=O)[O-].[Na+]", "정전기 안정화 (약음이온)"),
    "Quat-ammonium": ("[*:2]CC[N+](C)(C)C.[Br-]", "정전기 안정화 (양이온)"),
    "Sulfobetaine": ("[*:2]CC[N+](C)(C)CCCS(=O)(=O)[O-]", "쌍성이온 (내염성)"),
    "Dodecyl": ("[*:2]CCCCCCCCCCCC", "비극성 용매 용매화"),
    "Isobutylene-oligo": ("[*:2]CC(C)(C)CC(C)(C)CC(C)(C)C", "비극성 용매 입체 안정화"),
}


def sa_score(smiles: str) -> float | None:
    mol = Chem.MolFromSmiles(smiles)
    if mol is None or sascorer is None:
        return None
    return float(sascorer.calculateScore(mol))


def assemble(anchor: str, linker: str | None, tail: str) -> str | None:
    """Join fragments at the mapped dummy atoms and return canonical SMILES."""
    a = Chem.MolFromSmiles(anchor)
    if linker is None:
        t = Chem.MolFromSmiles(tail.replace("[*:2]", "[*:1]"))
        mol = Chem.molzip(a, t)
    else:
        mol = Chem.molzip(Chem.molzip(a, Chem.MolFromSmiles(linker)), Chem.MolFromSmiles(tail))
    if mol is None:
        return None
    try:
        Chem.SanitizeMol(mol)
    except Exception:
        return None
    return Chem.MolToSmiles(mol)


@lru_cache(maxsize=1)
def generate_library(max_sa: float = 6.0) -> tuple[Dispersant, ...]:
    """Enumerate anchor x linker x tail candidates (deduplicated, SA-filtered)."""
    seen: set[str] = set()
    out: list[Dispersant] = []
    for (an, (asmi, adesc)), (ln, lsmi), (tn, (tsmi, tdesc)) in product(
            ANCHORS.items(), LINKERS.items(), TAILS.items()):
        if an == "Dodecyl" and tn in ("Dodecyl", "Isobutylene-oligo"):
            continue  # no hydrophilic/hydrophobic contrast
        smi = assemble(asmi, lsmi, tsmi)
        if smi is None or smi in seen:
            continue
        sa = sa_score(smi)
        if sa is not None and sa > max_sa:
            continue
        seen.add(smi)
        mol = Chem.MolFromSmiles(smi)
        out.append(Dispersant(
            id=f"GEN-{an}-{ln}-{tn}",
            name=f"{an}–{ln}–{tn}",
            smiles=smi,
            dispersant_class="generated",
            is_polymer=0,
            mw=Descriptors.MolWt(mol),
            commercial=0,
            notes=f"anchor: {adesc} / tail: {tdesc}",
            source="generated",
        ))
    return tuple(out)
