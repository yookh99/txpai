"""Dispersant design model: particle + solvent -> recommended dispersants."""
from pathlib import Path

__version__ = "0.1.0"

DEFAULT_MODEL_PATH = Path(__file__).resolve().parent.parent / "models" / "default.joblib"


def get_default_model(path: Path = DEFAULT_MODEL_PATH, n: int = 4000, retrain: bool = False):
    """Load the default model, training it on the synthetic dataset if missing."""
    from .model import DispersionModel
    from .synthetic import make_synthetic_dataset

    if path.exists() and not retrain:
        return DispersionModel.load(path)
    df = make_synthetic_dataset(n=n)
    model = DispersionModel().fit(df)
    model.data_source = f"synthetic-oracle (n={n}) - 가상 데이터"
    model.save(path)
    return model
