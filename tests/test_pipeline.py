import pandas as pd
import pytest

from dispersant_design.catalog import load_dispersants, load_particles, load_solvents
from dispersant_design.features import ALL_FEATURES, dispersant_descriptors, system_features
from dispersant_design.generate import generate_library
from dispersant_design.model import DispersionModel, cross_validate
from dispersant_design.schema import Dispersant, validate_measurements
from dispersant_design.screen import candidate_pool, recommend
from dispersant_design.synthetic import make_synthetic_dataset


def test_catalog_smiles_parse():
    for d in load_dispersants().values():
        dispersant_descriptors(d.smiles, d.mw, d.is_polymer)


@pytest.mark.parametrize("did,lo,hi", [("TX100", 10, 15), ("BRIJ58", 13, 18), ("OA", 0, 7), ("SDBS", 11, 18)])
def test_hlb_estimates_are_reasonable(did, lo, hi):
    d = load_dispersants()[did]
    assert lo <= dispersant_descriptors(d.smiles, d.mw, d.is_polymer)["d_hlb"] <= hi


def test_pi_anchor_detected():
    d = load_dispersants()["PSA"]
    assert dispersant_descriptors(d.smiles, d.mw, 0)["d_largest_arom"] == 16


def test_feature_vector_complete():
    d = load_dispersants()["SDBS"]
    f = system_features(load_particles()["MWCNT"].to_dict(), load_solvents()["WATER"].to_dict(),
                        dispersant_descriptors(d.smiles, d.mw, 0), {"particle_wt_pct": 1, "dispersant_ratio": 1})
    assert set(ALL_FEATURES) <= set(f)


def test_generator_produces_valid_unique_molecules():
    lib = generate_library()
    assert len(lib) > 100
    assert len({d.smiles for d in lib}) == len(lib)


def test_schema_validation():
    ok = make_synthetic_dataset(n=20, seed=1)
    ids = (set(load_particles()), set(load_solvents()), set(load_dispersants()))
    assert validate_measurements(ok, *ids).ok
    bad = ok.copy()
    bad.loc[0, "particle_id"] = "UNOBTAINIUM"
    bad.loc[1, "stability_30d"] = 1.7
    assert len(validate_measurements(bad, *ids).errors) == 2


@pytest.fixture(scope="module")
def small_model():
    m = DispersionModel(n_members=3).fit(make_synthetic_dataset(n=800, seed=2))
    m.data_source = "test"
    return m


def test_predict_shapes_and_ranges(small_model):
    res = recommend(small_model, load_particles()["MWCNT"].to_dict(), load_solvents()["WATER"].to_dict(),
                    {"particle_wt_pct": 1.0, "ph": 7.0}, candidates=candidate_pool(True, False), top=None)
    assert len(res) == len(load_dispersants())
    assert res["stability"].between(0, 1).all()
    assert res["confidence"].between(0, 100).all()
    assert res["score"].is_monotonic_decreasing


def test_unseen_molecules_get_lower_confidence(small_model):
    seen = recommend(small_model, load_particles()["MWCNT"].to_dict(), load_solvents()["WATER"].to_dict(),
                     {"particle_wt_pct": 1.0}, candidates=candidate_pool(True, False), top=None)
    weird = recommend(small_model, load_particles()["MWCNT"].to_dict(), load_solvents()["WATER"].to_dict(),
                      {"particle_wt_pct": 1.0}, candidates=[
                          Dispersant(id="X", name="spiro-alkane", smiles="C1CCC2(CC1)CCCCC2")],
                      top=None)
    assert weird["novelty"].iloc[0] > seen["novelty"].median()


def test_cross_validate_runs():
    metrics, oof = cross_validate(make_synthetic_dataset(n=400, seed=3), n_splits=3, n_members=2)
    assert "stability_30d" in metrics and len(oof) == 400
