"""Command line interface.

  python -m dispersant_design synth --n 4000 --out synthetic.csv
  python -m dispersant_design validate my_data.csv
  python -m dispersant_design train --data my_data.csv --out models/my.joblib
  python -m dispersant_design evaluate --data my_data.csv --group dispersant_id
  python -m dispersant_design screen --particle MWCNT --solvent WATER --wt 1.0 --top 10
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import pandas as pd

from . import DEFAULT_MODEL_PATH, get_default_model
from .catalog import load_dispersants, load_particles, load_solvents
from .model import DispersionModel, cross_validate
from .schema import validate_measurements
from .screen import candidate_pool, recommend
from .synthetic import make_synthetic_dataset


def _load_data(path: str | None, n: int) -> pd.DataFrame:
    return pd.read_csv(path) if path else make_synthetic_dataset(n=n)


def main(argv=None) -> None:
    ap = argparse.ArgumentParser(prog="dispersant_design")
    sub = ap.add_subparsers(dest="cmd", required=True)

    s = sub.add_parser("synth", help="가상(합성) 학습 데이터 생성")
    s.add_argument("--n", type=int, default=4000)
    s.add_argument("--out", default="synthetic_measurements.csv")

    v = sub.add_parser("validate", help="측정 데이터 CSV 스키마 검증")
    v.add_argument("csv")

    t = sub.add_parser("train", help="모델 학습")
    t.add_argument("--data", help="측정 CSV (생략 시 가상 데이터)")
    t.add_argument("--n", type=int, default=4000)
    t.add_argument("--out", default=str(DEFAULT_MODEL_PATH))

    e = sub.add_parser("evaluate", help="그룹 교차검증 (미학습 분산제/입자 블라인드 테스트)")
    e.add_argument("--data")
    e.add_argument("--n", type=int, default=3000)
    e.add_argument("--group", default="dispersant_id", help="dispersant_id | particle_id | solvent_id")

    sc = sub.add_parser("screen", help="입자+용매에 대한 분산제 추천")
    sc.add_argument("--particle", default="MWCNT")
    sc.add_argument("--solvent", default="WATER")
    sc.add_argument("--wt", type=float, default=1.0)
    sc.add_argument("--ph", type=float, default=7.0)
    sc.add_argument("--top", type=int, default=10)
    sc.add_argument("--explore", type=float, default=0.0)
    sc.add_argument("--commercial-only", action="store_true")
    sc.add_argument("--no-generated", action="store_true")
    sc.add_argument("--model", default=str(DEFAULT_MODEL_PATH))

    a = ap.parse_args(argv)
    if a.cmd == "synth":
        df = make_synthetic_dataset(n=a.n)
        df.to_csv(a.out, index=False)
        print(f"{len(df)} rows -> {a.out}  (가상 데이터: 실측값 아님)")
    elif a.cmd == "validate":
        rep = validate_measurements(pd.read_csv(a.csv), set(load_particles()), set(load_solvents()),
                                    set(load_dispersants()))
        for w in rep.warnings:
            print("WARN ", w)
        for err in rep.errors:
            print("ERROR", err)
        print("OK" if rep.ok else f"{len(rep.errors)} errors")
        raise SystemExit(0 if rep.ok else 1)
    elif a.cmd == "train":
        df = _load_data(a.data, a.n)
        m = DispersionModel().fit(df)
        m.data_source = a.data or f"synthetic-oracle (n={a.n}) - 가상 데이터"
        m.save(a.out)
        print(f"trained on {len(df)} rows -> {a.out}")
    elif a.cmd == "evaluate":
        metrics, _ = cross_validate(_load_data(a.data, a.n), group_col=a.group)
        print(json.dumps(metrics, indent=2, ensure_ascii=False))
    elif a.cmd == "screen":
        path = Path(a.model)
        model = DispersionModel.load(path) if path.exists() else get_default_model(path)
        res = recommend(model, load_particles()[a.particle].to_dict(), load_solvents()[a.solvent].to_dict(),
                        {"particle_wt_pct": a.wt, "ph": a.ph, "sonication_j_per_ml": 500},
                        candidates=candidate_pool(include_generated=not a.no_generated),
                        exploration=a.explore, commercial_only=a.commercial_only, top=a.top)
        pd.set_option("display.width", 200, "display.max_colwidth", 60)
        print(res[["name", "best_ratio", "stability", "stability_std", "confidence", "mechanism"]]
              .round(3).to_string())
