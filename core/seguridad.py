"""Security mechanism: crime rate per commune with inertia, interventions and neighbor effects.

For each commune c and crime group g (property / violent components of the DMCS), the
baseline log rate follows an AR(1) towards the commune's long-run mean (inertia):

    x[t+1] = mu[c, g] + phi[g] * (x[t] - mu[c, g]) + sigma[g] * eps[t, c, g]

Interventions scale the baseline rate. A measure in commune c, with coverage k (share of the
commune's crime in the treated places) and progress p in [0, 1]:

    treated commune:   rate *= 1 - k * p * r[g]
    neighbor commune:  rate *= 1 - s * k * p * r[g]

- r[g] = 1 - 1 / OR[g]: reduction in the treated area derived from a meta-analytic odds ratio,
  drawn once per replica from its confidence interval (log-normal).
- s: neighbor share, drawn once per replica from an interval with an open sign (s < 0 is
  displacement, s > 0 diffusion of benefits).

Population does not enter (context rule): rates come from CEAD, not from simulated population.
Every random draw comes from a stream keyed by commune, group or measure id, so adding or
removing a policy never changes the other draws (common random numbers for attribution).
"""
from __future__ import annotations

import functools
import math
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

import numpy as np
from scipy import special

from core.credibilidad import DEFAULT_RHO, Measure, _stream, draw_execution

GROUPS: tuple[str, ...] = ("property", "violent")


@functools.cache
def _normal_z(level: float) -> float:
    """Two-sided standard normal quantile for a confidence level in (0, 1)."""
    return float(special.ndtri(0.5 + level / 2.0))


@dataclass(frozen=True)
class EffectSize:
    """Meta-analytic odds ratio (OR > 1 = less crime) with its confidence interval."""

    odds_ratio: float
    lower: float
    upper: float
    level: float  # confidence level of the interval, e.g. 0.95 or 0.90

    def __post_init__(self) -> None:
        if not 0 < self.lower <= self.odds_ratio <= self.upper:
            raise ValueError("need 0 < lower <= odds_ratio <= upper")
        if not 0 < self.level < 1:
            raise ValueError("level must lie in (0, 1)")

    def draw_reduction(self, rng: np.random.Generator) -> float:
        """Reduction in the treated area, 1 - 1/OR, with log(OR) normal from the interval."""
        z = _normal_z(self.level)
        se = (math.log(self.upper) - math.log(self.lower)) / (2.0 * z)
        odds = math.exp(rng.normal(math.log(self.odds_ratio), se))
        return float(1.0 - 1.0 / odds)


@dataclass(frozen=True)
class SecurityIntervention:
    measure: Measure
    communes: np.ndarray  # boolean mask of treated communes
    coverage: float  # share of each treated commune's crime in the treated places
    effects: dict[str, EffectSize]  # one per crime group
    years_to_full: int

    def __post_init__(self) -> None:
        if self.communes.dtype != bool or self.communes.ndim != 1:
            raise ValueError("communes must be a 1-D boolean mask")
        if not 0 <= self.coverage <= 1:
            raise ValueError("coverage must lie in [0, 1]")
        if set(self.effects) != set(GROUPS):
            raise ValueError(f"effects must cover exactly {GROUPS}")
        if self.years_to_full < 1:
            raise ValueError("years_to_full must be at least 1")


@dataclass(frozen=True)
class CrimeModel:
    codes: tuple[str, ...]
    log_mean: np.ndarray  # (n, groups): long-run mean of the log rate
    phi: np.ndarray  # (groups,)
    sigma: np.ndarray  # (groups,)
    neighbors: np.ndarray  # (n, n) boolean, zero diagonal

    def __post_init__(self) -> None:
        n, g = len(self.codes), len(GROUPS)
        if self.log_mean.shape != (n, g) or self.phi.shape != (g,) or self.sigma.shape != (g,):
            raise ValueError("log_mean must be (n, groups); phi and sigma (groups,)")
        if np.any(np.abs(self.phi) >= 1) or np.any(self.sigma < 0):
            raise ValueError("need |phi| < 1 and sigma >= 0")
        if self.neighbors.shape != (n, n) or self.neighbors.dtype != bool:
            raise ValueError("neighbors must be an (n, n) boolean matrix")
        if np.any(np.diag(self.neighbors)):
            raise ValueError("a commune is not its own neighbor")

    def baseline(self, log_rate0: np.ndarray, *, n_years: int, seed: int,
                 replica: int) -> np.ndarray:
        """(n_years, n, groups) baseline rates, no intervention."""
        n, g_count = len(self.codes), len(GROUPS)
        x = np.asarray(log_rate0, dtype=float).copy()
        if x.shape != (n, g_count):
            raise ValueError("log_rate0 must be (n, groups)")
        eps = np.empty((n_years, n, g_count))
        for c, code in enumerate(self.codes):
            for g, group in enumerate(GROUPS):
                eps[:, c, g] = _stream(seed, replica, "crime-noise", code, group).standard_normal(
                    n_years)
        log_mean = self.log_mean
        phi = self.phi
        sigma = self.sigma
        out = np.empty((n_years, n, g_count))
        for t in range(n_years):
            x = log_mean + phi * (x - log_mean) + sigma * eps[t]
            out[t] = x
        return np.exp(out, out=out)


def simulate_security(
    model: CrimeModel,
    log_rate0: np.ndarray,
    interventions: Sequence[SecurityIntervention],
    theta: np.ndarray,
    *,
    n_years: int,
    seed: int,
    replica: int,
    spillover: tuple[float, float],
    rho: float = DEFAULT_RHO,
    baseline: np.ndarray | None = None,
    latent_cache: dict[tuple[Any, ...], Any] | None = None,
) -> np.ndarray:
    """(n_years, n, groups) crime rates for one replica of one scenario."""
    lo, hi = spillover
    if lo > hi:
        raise ValueError("spillover must be (low, high) with low <= high")
    if not 0.0 <= rho < 1.0:
        raise ValueError("rho must lie in [0, 1)")
    if n_years < 0:
        raise ValueError("n_years must be non-negative")
    n = len(model.codes)
    if baseline is None:
        rates = model.baseline(log_rate0, n_years=n_years, seed=seed, replica=replica)
    else:
        rates = np.array(baseline, dtype=float, copy=True)
        if rates.shape != (n_years, n, len(GROUPS)):
            raise ValueError(
                f"baseline must have shape ({n_years}, {n}, {len(GROUPS)}), got {rates.shape}"
            )
    if len(interventions) == 0:
        theta_arr = np.asarray(theta, dtype=float)
        if theta_arr.shape != (0,):
            raise ValueError(f"theta must have shape (0,), got {theta_arr.shape}")
        return rates
    measures = [iv.measure for iv in interventions]
    executed = draw_execution(
        theta,
        measures,
        n_years=n_years,
        seed=seed,
        replica=replica,
        rho=rho,
        latent_cache=latent_cache,
    )
    share = lo + (hi - lo) * _stream(seed, replica, "spillover").random()
    for iv, row in zip(interventions, executed, strict=True):
        if iv.communes.shape != (n,):
            raise ValueError(f"intervention {iv.measure.id}: mask has the wrong length")
        if not np.any(row):
            continue
        treated_idx = np.flatnonzero(iv.communes)
        if treated_idx.size == 0:
            continue
        exposed_idx = np.flatnonzero(
            model.neighbors[:, treated_idx].any(axis=1) & ~iv.communes
        )
        progress = np.minimum(np.cumsum(row) / iv.years_to_full, 1.0)  # (years,)
        for g, group in enumerate(GROUPS):
            reduction = iv.effects[group].draw_reduction(
                _stream(seed, replica, "effect", iv.measure.id, group))
            cut = iv.coverage * progress[:, None] * reduction  # (years, 1)
            rates[:, treated_idx, g] *= 1.0 - cut
            if share != 0.0 and exposed_idx.size > 0:
                rates[:, exposed_idx, g] *= 1.0 - share * cut
    return rates
