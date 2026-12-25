"""Climate risk per commune and year from ARClim climate-model runs.

ARClim series are inputs, not results. Each replica draws one climate-model run (a GCM, then
one of its runs), and the engine computes each indicator's change against that run's own
1991-2020 mean: modelled absolute levels are biased, changes within a run are not.

Every risk reports its components in physical units. There is no composite score, because
weighting the components would put invented numbers into the result.
"""
from __future__ import annotations

import math
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from functools import reduce
from pathlib import Path

import numpy as np
import pandas as pd

from core.credibilidad import _stream

DATA = Path(__file__).resolve().parents[1] / "data" / "arclim"
BASELINE = (1991, 2020)
WINDOW_BEFORE, WINDOW_AFTER = 10, 9  # 20-year window t-10..t+9, as ARClim's 2041-2060

# risk -> [(indicator, kind of change, unit of the change)]
RISKS: dict[str, list[tuple[str, str, str]]] = {
    "hidrico": [("pr_sum", "rel", "%"), ("drought_periods", "abs", "pp")],
    "inundacion": [("maximum_daily_precipitation", "rel", "%"), ("days_over_50mm", "abs", "días")],
    "calor": [("hot_days", "abs", "días"), ("degdays_above_25", "abs", "grados-día")],
}

Run = tuple[str, str]  # (gcm, corrida)


@dataclass(frozen=True)
class Series:
    """One indicator under one scenario: values[run, commune, year]."""
    runs: list[Run]
    communes: list[str]
    years: np.ndarray
    values: np.ndarray


def load_series(indicator: str, scenario: str, root: Path = DATA) -> Series:
    df = pd.read_csv(root / f"series_{indicator}_{scenario}.csv.gz", dtype={"codigo_comuna": str})
    year_cols = [c for c in df.columns if c.isdigit()]
    runs = sorted(set(zip(df["gcm"], df["corrida"])))
    communes = sorted(df["codigo_comuna"].unique())
    values = np.full((len(runs), len(communes), len(year_cols)), np.nan)
    run_index = {r: i for i, r in enumerate(runs)}
    commune_index = {c: i for i, c in enumerate(communes)}
    r_idx = np.fromiter(
        (run_index[r] for r in zip(df["gcm"], df["corrida"])), dtype=np.intp, count=len(df)
    )
    c_idx = df["codigo_comuna"].map(commune_index).to_numpy(dtype=np.intp)
    values[r_idx, c_idx] = df[year_cols].to_numpy(dtype=float)
    return Series(runs, communes, np.array([int(c) for c in year_cols]), values)


def change(values: np.ndarray, years: np.ndarray, kind: str, out_years: Sequence[int]) -> np.ndarray:
    """Change of the 20-year window around each out year against the 1991-2020 mean.

    values[..., year]; returns values[..., len(out_years)]. kind "rel" gives percent, "abs"
    the difference in the indicator's own unit.
    """
    years = np.asarray(years)
    values = np.asarray(values, dtype=float)
    base = values[..., (years >= BASELINE[0]) & (years <= BASELINE[1])].mean(axis=-1)
    if len(out_years) == 0:
        return np.empty(values.shape[:-1] + (0,), dtype=float)
    if years.size == 0:
        raise ValueError("years must not be empty")
    if years.size > 1 and not np.all(years[:-1] < years[1:]):
        order = np.argsort(years)
        years_s = years[order]
        vals_s = values[..., order]
    else:
        years_s = years
        vals_s = values
    y_min, y_max = int(years_s[0]), int(years_s[-1])
    out_arr = np.asarray(out_years)
    los = out_arr - WINDOW_BEFORE
    his = out_arr + WINDOW_AFTER
    if np.any(los < y_min) or np.any(his > y_max):
        bad = next(t for t, lo, hi in zip(out_years, los, his, strict=True)
                   if lo < y_min or hi > y_max)
        raise ValueError(f"year {bad} needs data for {bad - WINDOW_BEFORE}-{bad + WINDOW_AFTER}")
    if not np.isfinite(vals_s).all():
        out = np.empty(values.shape[:-1] + (len(out_years),), dtype=float)
        for i, (lo, hi) in enumerate(zip(los, his, strict=True)):
            window = vals_s[..., (years_s >= lo) & (years_s <= hi)].mean(axis=-1)
            out[..., i] = 100.0 * (window / base - 1.0) if kind == "rel" else window - base
        return out
    prefix = np.zeros(vals_s.shape[:-1] + (vals_s.shape[-1] + 1,), dtype=float)
    np.cumsum(vals_s, axis=-1, out=prefix[..., 1:])
    starts = np.searchsorted(years_s, los, side="left")
    stops = np.searchsorted(years_s, his, side="right")
    windows = (prefix[..., stops] - prefix[..., starts]) / (stops - starts)
    return (100.0 * (windows / base[..., None] - 1.0)
            if kind == "rel" else windows - base[..., None])


def _weighted_quantiles(
    values: np.ndarray, weights: np.ndarray, quantiles: Sequence[float]
) -> np.ndarray:
    """Exact match to np.quantile(np.repeat(values, weights, axis=0), quantiles, axis=0).

    values: (n_runs, ...); weights: (n_runs,) non-negative integer counts summing to N >= 1.
    Uses linear interpolation identical to NumPy's default quantile method.
    """
    weights = np.asarray(weights)
    if not np.issubdtype(weights.dtype, np.integer) or not np.all(weights >= 0):
        raise ValueError("weights must be non-negative integers")
    nz = weights > 0
    w = np.asarray(weights[nz], dtype=np.int64)
    v = values[nz]
    n = int(w.sum())
    if n == 0:
        raise ValueError("weights must sum to at least 1")
    qs = np.asarray(quantiles, dtype=float)
    if not np.all(np.isfinite(qs)) or np.any((qs < 0.0) | (qs > 1.0)):
        raise ValueError("quantiles must be finite and lie in [0, 1]")
    if not np.isfinite(v).all():
        return np.quantile(np.repeat(v, w, axis=0), qs, axis=0)
    flat = v.reshape(v.shape[0], -1)
    m = flat.shape[1]
    order = np.argsort(flat, axis=0)
    sorted_v = np.take_along_axis(flat, order, axis=0)
    cum_w = np.cumsum(w[order], axis=0)
    cols = np.arange(m)
    out = np.empty((len(qs), m), dtype=float)
    for qi, q in enumerate(qs):
        h = float(q) * (n - 1)
        lo = math.floor(h)
        hi = math.ceil(h)
        idx_lo = (cum_w <= lo).sum(axis=0)
        if hi == lo:
            out[qi] = sorted_v[idx_lo, cols]
        else:
            frac = h - lo
            idx_hi = (cum_w <= hi).sum(axis=0)
            v_lo = sorted_v[idx_lo, cols]
            v_hi = sorted_v[idx_hi, cols]
            out[qi] = v_lo + frac * (v_hi - v_lo)
    return out.reshape((len(qs),) + values.shape[1:])


def common_runs(series: Iterable[Series]) -> list[Run]:
    """Runs present in every indicator, so one draw gives a coherent climate world."""
    return sorted(reduce(set.intersection, (set(s.runs) for s in series)))


def draw_run(runs: Sequence[Run], *, seed: int, replica: int) -> Run:
    """A climate model uniformly, then one of its runs: models with more runs are not favoured."""
    rng = _stream(seed, replica, "clima-corrida")
    gcms = sorted({g for g, _ in runs})
    gcm = gcms[rng.integers(len(gcms))]
    own = sorted(r for r in runs if r[0] == gcm)
    return own[rng.integers(len(own))]


def simulate_climate(scenario: str, *, seed: int, replicas: int, years: Sequence[int],
                     root: Path = DATA) -> dict:
    """Per risk and component, p10/p50/p90 of the change across replicas, per commune and year."""
    series = {ind: load_series(ind, scenario, root)
              for components in RISKS.values() for ind, _, _ in components}
    available = common_runs(series.values())
    gcms = sorted({g for g, _ in available})
    runs_by_gcm = {g: sorted(r for r in available if r[0] == g) for g in gcms}
    n_gcms = len(gcms)
    drawn: list[Run] = []
    for r in range(replicas):
        rng = _stream(seed, r, "clima-corrida")
        own = runs_by_gcm[gcms[int(rng.integers(n_gcms))]]
        drawn.append(own[int(rng.integers(len(own)))])
    avail_index = {r: i for i, r in enumerate(available)}
    drawn_avail_idx = [avail_index[r] for r in drawn]
    risks: dict[str, dict] = {}
    for risk, components in RISKS.items():
        risks[risk] = {}
        for ind, kind, unit in components:
            s = series[ind]
            per_run = change(s.values, s.years, kind, years)  # (runs, communes, years)
            run_index = {r: i for i, r in enumerate(s.runs)}
            idx = np.fromiter((run_index[r] for r in drawn), dtype=np.intp, count=replicas)
            weights = np.bincount(idx, minlength=len(s.runs))
            q = _weighted_quantiles(per_run, weights, (0.1, 0.5, 0.9))  # (3, communes, years)
            q_r = np.round(q, 1).tolist()
            risks[risk][ind] = {
                "unidad": unit,
                "por_comuna": {
                    c: {"p10": q_r[0][ci], "p50": q_r[1][ci], "p90": q_r[2][ci]}
                    for ci, c in enumerate(s.communes)
                },
            }
    return {
        "escenario": scenario,
        "anios": list(years),
        "corridas_disponibles": [f"{g}/{c}" for g, c in available],
        "corridas": drawn_avail_idx,  # run drawn by each replica
        "riesgos": risks,
    }
