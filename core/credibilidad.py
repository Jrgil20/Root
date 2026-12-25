"""Execution credibility: which plan measures are carried out each simulated year.

Design and sources: docs/credibilidad.md.

Two random levels, kept on separate streams:
- theta (credibility): drawn once per replica from Beta(alpha, beta), correlated within an
  executor (shared uncertainty about the executor). Epistemic uncertainty.
- execution: drawn once per year with theta fixed, correlated within an executor through a
  one-factor Gaussian copula. Aleatoric uncertainty.

Every measure and every executor owns a random stream keyed by its id, so adding or removing
a measure never changes the draws of the others (common random numbers for attribution).
"""
from __future__ import annotations

import functools
import hashlib
import math
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any, Literal

import numpy as np
from scipy import special

Provenance = Literal["medida", "tasa_base", "supuesto"]

# Assumption (docs/credibilidad.md): within-executor failure correlation until history allows
# estimating it.
DEFAULT_RHO = 0.3
# Assumption (docs/credibilidad.md): share of the uncertainty about a measure's credibility that
# belongs to its executor. Chosen before running the promises comparison, which reports 0 too.
DEFAULT_RHO_THETA = 0.5


def _beta_ppf(p: float, a: float, b: float) -> float:
    """Exact Beta(a, b) inverse CDF with fast scipy.special.betaincinv dispatch."""
    if not (a > 0 and b > 0):
        return float("nan")
    if p <= 0.0:
        return 0.0
    if p >= 1.0:
        return 1.0
    if not (0.0 < p < 1.0):
        return float("nan")
    val = float(special.betaincinv(a, b, p))
    if not math.isfinite(val):
        from scipy import stats

        return float(stats.beta.ppf(p, a, b))
    return val


@dataclass(frozen=True)
class BetaCredibility:
    """Beta(alpha, beta) belief about a measure's annual probability of execution."""

    alpha: float
    beta: float

    def __post_init__(self) -> None:
        if not (self.alpha > 0 and self.beta > 0):
            raise ValueError("alpha and beta must be positive")

    @property
    def mean(self) -> float:
        return self.alpha / (self.alpha + self.beta)

    def update(self, fulfilled: int, total: int) -> BetaCredibility:
        """Beta-Binomial posterior after observing `fulfilled` of `total` commitments."""
        if total < 0 or not 0 <= fulfilled <= total:
            raise ValueError("need 0 <= fulfilled <= total")
        return BetaCredibility(self.alpha + fulfilled, self.beta + total - fulfilled)

    def summary(self) -> dict[str, float]:
        """p10 / media / p90, the shape published in simulacion.json."""
        p10, p90 = special.betaincinv(self.alpha, self.beta, [0.1, 0.9])
        return {"p10": float(p10), "media": self.mean, "p90": float(p90)}


@dataclass(frozen=True)
class Measure:
    id: str
    executor: str
    credibility: BetaCredibility
    provenance: Provenance


@functools.cache
def _label_key(*labels: str) -> int:
    """Stable 64-bit integer key for a sequence of stream labels."""
    digest = hashlib.sha256("\x1f".join(labels).encode()).digest()
    return int.from_bytes(digest[:8], "little")


def _stream(seed: int, replica: int, *labels: str) -> np.random.Generator:
    """Random stream keyed by labels, stable across runs and independent of list order."""
    return np.random.default_rng(np.random.SeedSequence([seed, replica, _label_key(*labels)]))


def draw_theta_latent(
    measures: Sequence[Measure],
    *,
    seed: int,
    replica: int,
    rho_theta: float = DEFAULT_RHO_THETA,
    latent_cache: dict[tuple[Any, ...], Any] | None = None,
) -> np.ndarray:
    """Standard-normal copula latents for each measure's credibility draw.

    latent_i = sqrt(rho_theta) * z[executor] + sqrt(1 - rho_theta) * eps_i
    """
    _check_unique(measures)
    if not 0 <= rho_theta < 1:
        raise ValueError("rho_theta must lie in [0, 1)")
    n = len(measures)
    if n == 0:
        return np.empty(0, dtype=float)
    sqrt_rho = math.sqrt(rho_theta)
    sqrt_1m_rho = math.sqrt(1.0 - rho_theta)
    shocks: dict[str, float] = {}
    latents = np.empty(n, dtype=float)
    for i, m in enumerate(measures):
        if latent_cache is not None:
            lkey = ("theta-latent", seed, replica, rho_theta, m.executor, m.id)
            cached = latent_cache.get(lkey)
            if cached is not None:
                latents[i] = cached
                continue
        if m.executor not in shocks:
            if latent_cache is not None:
                skey = ("theta-shock", seed, replica, m.executor)
                if skey not in latent_cache:
                    latent_cache[skey] = float(
                        _stream(seed, replica, "theta-shock", m.executor).standard_normal()
                    )
                shocks[m.executor] = latent_cache[skey]
            else:
                shocks[m.executor] = float(
                    _stream(seed, replica, "theta-shock", m.executor).standard_normal()
                )
        if latent_cache is not None:
            okey = ("theta", seed, replica, m.id)
            if okey not in latent_cache:
                latent_cache[okey] = float(
                    _stream(seed, replica, "theta", m.id).standard_normal()
                )
            val = sqrt_rho * shocks[m.executor] + sqrt_1m_rho * latent_cache[okey]
            latent_cache[lkey] = val
            latents[i] = val
        else:
            own = float(_stream(seed, replica, "theta", m.id).standard_normal())
            latents[i] = sqrt_rho * shocks[m.executor] + sqrt_1m_rho * own
    return latents


def draw_theta(
    measures: Sequence[Measure],
    *,
    seed: int,
    replica: int,
    rho_theta: float = DEFAULT_RHO_THETA,
    latent_cache: dict[tuple[Any, ...], Any] | None = None,
) -> np.ndarray:
    """One credibility value per measure for this replica.

    Each theta keeps its own Beta marginal exactly; rho_theta makes the measures of one executor
    share part of the uncertainty about that executor (one-factor Gaussian copula):

        latent_i = sqrt(rho_theta) * z[executor] + sqrt(1 - rho_theta) * eps_i
        theta_i  = BetaPPF(Phi(latent_i); alpha_i, beta_i)
    """
    latents = draw_theta_latent(
        measures,
        seed=seed,
        replica=replica,
        rho_theta=rho_theta,
        latent_cache=latent_cache,
    )
    if latents.size == 0:
        return latents
    probs = special.ndtr(latents)
    theta = np.empty(len(measures), dtype=float)
    for i, m in enumerate(measures):
        theta[i] = _beta_ppf(float(probs[i]), m.credibility.alpha, m.credibility.beta)
    return theta


def _draw_execution_latent(
    measures: Sequence[Measure],
    *,
    n_years: int,
    seed: int,
    replica: int,
    rho: float = DEFAULT_RHO,
    latent_cache: dict[tuple[Any, ...], Any] | None = None,
) -> np.ndarray:
    """(n_measures, n_years) standard-normal copula latents (caller validates uniqueness)."""
    if not 0 <= rho < 1:
        raise ValueError("rho must lie in [0, 1)")
    if n_years < 0:
        raise ValueError("n_years must be non-negative")
    n = len(measures)
    if n == 0 or n_years == 0:
        return np.empty((n, n_years), dtype=float)
    sqrt_rho = math.sqrt(rho)
    sqrt_1m_rho = math.sqrt(1.0 - rho)
    shocks: dict[str, np.ndarray] = {}
    latents = np.empty((n, n_years), dtype=float)
    for i, m in enumerate(measures):
        if latent_cache is not None:
            lkey = ("exec-latent", seed, replica, rho, n_years, m.executor, m.id)
            cached = latent_cache.get(lkey)
            if cached is not None:
                latents[i] = cached
                continue
        if m.executor not in shocks:
            if latent_cache is not None:
                skey = ("shock", seed, replica, n_years, m.executor)
                if skey not in latent_cache:
                    latent_cache[skey] = _stream(
                        seed, replica, "shock", m.executor
                    ).standard_normal(n_years)
                shocks[m.executor] = latent_cache[skey]
            else:
                shocks[m.executor] = _stream(
                    seed, replica, "shock", m.executor
                ).standard_normal(n_years)
        if latent_cache is not None:
            okey = ("eps", seed, replica, n_years, m.id)
            if okey not in latent_cache:
                latent_cache[okey] = _stream(seed, replica, "eps", m.id).standard_normal(n_years)
            val = sqrt_rho * shocks[m.executor] + sqrt_1m_rho * latent_cache[okey]
            latent_cache[lkey] = val
            latents[i] = val
        else:
            own = _stream(seed, replica, "eps", m.id).standard_normal(n_years)
            latents[i] = sqrt_rho * shocks[m.executor] + sqrt_1m_rho * own
    return latents


def draw_execution_latent(
    measures: Sequence[Measure],
    *,
    n_years: int,
    seed: int,
    replica: int,
    rho: float = DEFAULT_RHO,
    latent_cache: dict[tuple[Any, ...], Any] | None = None,
) -> np.ndarray:
    """(n_measures, n_years) standard-normal copula latents for annual execution draws."""
    _check_unique(measures)
    return _draw_execution_latent(
        measures,
        n_years=n_years,
        seed=seed,
        replica=replica,
        rho=rho,
        latent_cache=latent_cache,
    )


def draw_execution(
    theta: np.ndarray,
    measures: Sequence[Measure],
    *,
    n_years: int,
    seed: int,
    replica: int,
    rho: float = DEFAULT_RHO,
    latent_cache: dict[tuple[Any, ...], Any] | None = None,
) -> np.ndarray:
    """Boolean array (n_measures, n_years): whether each measure is executed each year.

    P(executed) equals theta exactly for every measure and year; rho only correlates failures
    of measures that share an executor.
    """
    _check_unique(measures)
    theta = np.asarray(theta, dtype=float)
    n = len(measures)
    if theta.shape != (n,):
        raise ValueError(f"theta must have shape ({n},), got {theta.shape}")
    if np.any((theta < 0) | (theta > 1)) or not np.all(np.isfinite(theta)):
        raise ValueError("theta must lie in [0, 1]")
    if not 0 <= rho < 1:
        raise ValueError("rho must lie in [0, 1)")
    if n_years < 0:
        raise ValueError("n_years must be non-negative")

    if n == 0 or n_years == 0:
        return np.empty((n, n_years), dtype=bool)
    if np.all(theta == 0.0):
        return np.zeros((n, n_years), dtype=bool)
    if np.all(theta == 1.0):
        return np.ones((n, n_years), dtype=bool)

    executed = np.empty((n, n_years), dtype=bool)
    is_zero = theta == 0.0
    is_one = theta == 1.0
    if np.any(is_zero):
        executed[is_zero] = False
    if np.any(is_one):
        executed[is_one] = True
    active_idx = np.flatnonzero(~(is_zero | is_one))
    if active_idx.size > 0:
        thresholds = special.ndtri(theta[active_idx])
        active_measures = [measures[int(i)] for i in active_idx]
        latents = _draw_execution_latent(
            active_measures,
            n_years=n_years,
            seed=seed,
            replica=replica,
            rho=rho,
            latent_cache=latent_cache,
        )
        executed[active_idx] = latents < thresholds[:, None]
    return executed


def _check_unique(measures: Sequence[Measure]) -> None:
    ids = [m.id for m in measures]
    if len(set(ids)) != len(ids):
        raise ValueError("measure ids must be unique")
