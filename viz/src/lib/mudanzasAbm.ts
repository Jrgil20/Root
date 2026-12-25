/**
 * Agent-based moves simulation: saturation and spill (docs/modelo-mudanzas-abm.md).
 *
 * Agents are groups of `tamanoGrupo` persons. Every year, on the start-of-year state:
 *   1. capacity grows with building permits;
 *   2. exact Multinomial draw per comuna (3 sequential Binomial draws): dies / leaves the region /
 *      seeks an internal move / stays;
 *   3. births (Poisson) as local groups in their comuna (they may overfill it);
 *   4. arrivals from other regions and from abroad (Poisson);
 *   5. everyone seeking a destination, in random order, picks a comuna with room by weight:
 *      internal from i → observed shares destinos[i][j] (precomputed CDF);
 *      from other regions → measured geography (per-year CDF);
 *      from abroad → measured geography ('fijo', per-year CDF) or (foreign stock + 1)^phi ('redes',
 *      maintained in a Fenwick tree / BIT for O(log n) updates and sampling, including a second
 *      BIT for available-only capacity). A full comuna drops out of the draw (spill); with no room
 *      anywhere the demand is unmet.
 * With infinite capacity and 'fijo', every component's expected value equals the deterministic
 * model of demografia.ts (parity tests in mudanzasAbm.test.ts). Pure functions, seeded PRNG.
 */
import { MULTIPLICADORES_BASE, leerDemografia, type Demografia, type Multiplicadores } from './demografia'
import { crearPrng, type Prng } from './prng'

export interface ParametrosAbm extends Demografia {
  /** Housing capacity per comuna in persons; absent = infinite. */
  capacidad_inicial?: number[]
  /** New dwellings per year (building permits). Needs `personas_por_vivienda`. */
  permisos_anuales?: number[]
  personas_por_vivienda?: number[]
  /** Foreign-born persons living in each comuna at the start. */
  stock_extranjero?: number[]
  /** Network exponent of the 'redes' rule (fitted in experiments/validar_redes.py). */
  phi?: number
}

export type Evento =
  | { tipo: 'ola_migratoria'; desde: number; anios: number; m: number }
  | { tipo: 'densificar'; comuna: number; desde: number; m: number }
  | { tipo: 'crisis'; desde: number; anios: number; m: number }

export interface OpcionesAbm {
  semilla: number
  tamanoGrupo?: number
  modoExtranjero: 'fijo' | 'redes'
  multiplicadores?: Multiplicadores
  eventos?: Evento[]
}

export interface ResultadoAbm {
  /** (years, comunas) persons. */
  poblacion: number[][]
  /** (years, comunas) capacity in persons; Infinity when capacity is not limited. */
  capacidad: number[][]
  /** (years, comunas) persons / capacity; null when capacity is not limited. */
  ocupacion: (number | null)[][]
  /** Per simulated year: internal moves between comunas (indices) in persons. */
  flujos: { origen: number; destino: number; personas: number }[][]
  nacimientos: number[][]
  defunciones: number[][]
  llegadasExtranjero: number[][]
  llegadasRegiones: number[][]
  /** Persons who left the region from each comuna. */
  salidasRegion: number[][]
  /** Comunas (indices) without room for one more group at the end of the year. */
  saturadas: number[][]
  /** Groups whose preferred destination was full and went elsewhere. */
  derrames: number[]
  /** Groups that found no room anywhere (internal ones stayed, external ones did not come). */
  noAtendida: number[]
}

/** Lightweight subset of `ResultadoAbm` used by occupancy and saturation summaries. */
export type CorridaOcupacion = Pick<ResultadoAbm, 'ocupacion' | 'saturadas'>

/** Compact typed-array representation of multiple runs for zero-copy Worker transfer. */
export interface SimulacionAbmCompacta {
  total: { p10: number[]; p50: number[]; p90: number[] }
  /** Flat (replicas * anios * n) occupancy ratio; NaN when capacity is unlimited. */
  ocupacion: Float32Array
  /** Flat (replicas * max(0, anios - 1) * n) saturation flags (1 = full, 0 = room). */
  saturadas: Uint8Array
  n: number
  anios: number
  replicas: number
}

const ORIGEN_REGION = -1
const ORIGEN_EXTRANJERO = -2

/** Reads demografia.json including its `abm` block (capacity, permits, foreign stock, phi). */
export function leerParametrosAbm(raw: unknown): ParametrosAbm {
  const d = leerDemografia(raw)
  const abm = (raw as { abm?: Record<string, unknown> })?.abm
  const n = d.comunas.length
  const vectorNoNeg = (v: unknown) =>
    Array.isArray(v) && v.length === n && v.every((x) => typeof x === 'number' && Number.isFinite(x) && x >= 0) ? (v as number[]) : undefined
  return {
    ...d,
    capacidad_inicial: vectorNoNeg(abm?.capacidad_inicial),
    permisos_anuales: vectorNoNeg(abm?.permisos_anuales),
    personas_por_vivienda: vectorNoNeg(abm?.personas_por_vivienda),
    stock_extranjero: vectorNoNeg(abm?.stock_extranjero),
    phi: typeof abm?.phi === 'number' && Number.isFinite(abm.phi) ? abm.phi : undefined,
  }
}

function factor(eventos: Evento[], tipo: 'ola_migratoria' | 'crisis', anio: number): number {
  let m = 1
  for (const e of eventos) if (e.tipo === tipo && anio >= e.desde && anio < e.desde + e.anios) m *= e.m
  return m
}

/** Precomputed immutable structures and reusable scratch buffers across replicas. */
interface PreparadoAbm {
  n: number
  T: number
  limitada: boolean
  phi: number
  bitMaxPow: number
  destWeights: Float64Array
  destCdf: Float64Array
  destTotal: Float64Array
  destBest: Int16Array
  counts: Int32Array
  nextCounts: Int32Array
  ocupadasG: Int32Array
  room: Uint8Array
  capacidad: Float64Array
  stock: Float64Array
  P: Float64Array
  regWeights: Float64Array
  regCdf: Float64Array
  extWeights: Float64Array
  extCdf: Float64Array
  extBit: Float64Array
  availExtBit: Float64Array
  buscan: Int16Array
  flujoMat: Int32Array | null
  flujoIdx: Int32Array | null
}

function prepararAbm(p: ParametrosAbm, necesitaFlujos: boolean): PreparadoAbm {
  const n = p.comunas.length
  const T = p.anios.length
  const limitada = !!p.capacidad_inicial
  const phi = p.phi ?? 1

  let bitMaxPow = 1
  while ((bitMaxPow << 1) <= n) bitMaxPow <<= 1

  const destWeights = new Float64Array(n * n)
  const destCdf = new Float64Array(n * n)
  const destTotal = new Float64Array(n)
  const destBest = new Int16Array(n)
  for (let i = 0; i < n; i++) {
    const fila = p.destinos[i]!
    const base = i * n
    let acc = 0
    let best = -1
    let bestW = 0
    for (let j = 0; j < n; j++) {
      const w = j === i ? 0 : fila[j]!
      destWeights[base + j] = w
      if (w > bestW) {
        bestW = w
        best = j
      }
      acc += w
      destCdf[base + j] = acc
    }
    destTotal[i] = acc
    destBest[i] = best
  }

  return {
    n,
    T,
    limitada,
    phi,
    bitMaxPow,
    destWeights,
    destCdf,
    destTotal,
    destBest,
    counts: new Int32Array(n),
    nextCounts: new Int32Array(n),
    ocupadasG: new Int32Array(n),
    room: new Uint8Array(n),
    capacidad: new Float64Array(n),
    stock: new Float64Array(n),
    P: new Float64Array(n),
    regWeights: new Float64Array(n),
    regCdf: new Float64Array(n),
    extWeights: new Float64Array(n),
    extCdf: new Float64Array(n),
    extBit: new Float64Array(n + 1),
    availExtBit: new Float64Array(n + 1),
    buscan: new Int16Array(2048),
    flujoMat: necesitaFlujos ? new Int32Array(n * n) : null,
    flujoIdx: necesitaFlujos ? new Int32Array(n * n) : null,
  }
}

function bitAdd(bit: Float64Array, n: number, idx0: number, delta: number): void {
  for (let i = idx0 + 1; i <= n; i += i & -i) bit[i]! += delta
}

function bitFind(bit: Float64Array, n: number, bitMaxPow: number, target: number): number {
  let idx = 0
  let sum = 0
  for (let step = bitMaxPow; step > 0; step >>= 1) {
    const next = idx + step
    if (next <= n && sum + bit[next]! <= target) {
      sum += bit[next]!
      idx = next
    }
  }
  return idx < n ? idx : n - 1
}

function cdfFind(cdf: Float64Array, offset: number, n: number, target: number): number {
  let lo = 0
  let hi = n - 1
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (cdf[offset + mid]! > target) hi = mid
    else lo = mid + 1
  }
  return lo
}

function sampleMasked(weights: Float64Array, offset: number, room: Uint8Array, n: number, rng: Prng): number {
  let tot = 0
  for (let j = 0; j < n; j++) if (room[j] === 1) tot += weights[offset + j]!
  if (!(tot > 0)) return -1
  let u = rng.uniform() * tot
  let ultimo = -1
  for (let j = 0; j < n; j++) {
    if (room[j] === 0) continue
    const w = weights[offset + j]!
    if (w <= 0) continue
    ultimo = j
    u -= w
    if (u < 0) return j
  }
  return ultimo
}

function cdfSampleAvail(
  cdf: Float64Array,
  weights: Float64Array,
  offset: number,
  tot: number,
  room: Uint8Array,
  n: number,
  rng: Prng,
): number {
  if (!(tot > 0)) return -1
  for (let tries = 0; tries < 2; tries++) {
    const target = rng.uniform() * tot
    let lo = 0
    let hi = n - 1
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (cdf[offset + mid]! > target) hi = mid
      else lo = mid + 1
    }
    if (room[lo] === 1) return lo
  }
  return sampleMasked(weights, offset, room, n, rng)
}

interface CompactOut {
  ocupacion: Float32Array
  saturadas: Uint8Array
  totales: Float64Array
  replicaIdx: number
}

function ejecutarCorrida(
  p: ParametrosAbm,
  o: OpcionesAbm,
  semilla: number,
  prep: PreparadoAbm,
  compact?: CompactOut,
): ResultadoAbm | null {
  const { n, T, limitada, phi, bitMaxPow, destWeights, destCdf, destTotal, destBest } = prep
  const { ocupadasG, room, capacidad, stock, P, regWeights, regCdf, extWeights, extCdf, extBit, availExtBit } = prep
  let counts = prep.counts
  let nextCounts = prep.nextCounts
  let buscan = prep.buscan
  const tamano = o.tamanoGrupo ?? 250
  const mult = o.multiplicadores ?? MULTIPLICADORES_BASE
  const eventos = o.eventos ?? []
  const modoRedes = o.modoExtranjero === 'redes'
  const rng: Prng = crearPrng(semilla)

  const capIni = p.capacidad_inicial
  const stockIni = p.stock_extranjero
  const tasasMort = p.tasas.mortalidad
  const tasasSal = p.tasas.salen_regiones
  const tasasNat = p.tasas.natalidad
  const tasasLlegReg = p.tasas.llegan_regiones
  const tasasLlegExt = p.tasas.llegan_extranjero
  const tasaSalida = p.tasa_salida
  const permisosAnuales = p.permisos_anuales
  const ppv = p.personas_por_vivienda

  // Initialize state.
  let totalPersonas = 0
  for (let i = 0; i < n; i++) {
    const g = Math.round(p.poblacion_inicial[i]! / tamano)
    counts[i] = g
    totalPersonas += g * tamano
    capacidad[i] = limitada ? capIni![i]! : Infinity
    stock[i] = stockIni ? stockIni[i]! : 0
  }

  // Initialize Fenwick tree for foreign stock weights in 'redes' mode (one Math.pow per comuna total).
  let extTotal = 0
  let extBest = -1
  let extBestWeight = 0
  if (modoRedes) {
    extBit.fill(0)
    for (let j = 0; j < n; j++) {
      const w = (stock[j]! + 1) ** phi
      extWeights[j] = w
      extTotal += w
      bitAdd(extBit, n, j, w)
      if (w > extBestWeight) {
        extBestWeight = w
        extBest = j
      }
    }
  }

  const completo = !compact
  const calcOcupacion = (pop: number, cap: number): number => (cap === 0 ? (pop > 0 ? Infinity : 0) : pop / cap)
  const r: ResultadoAbm | null = completo
    ? {
        poblacion: [Array.from({ length: n }, (_, j) => counts[j]! * tamano)],
        capacidad: [Array.from(capacidad)],
        ocupacion: [Array.from({ length: n }, (_, j) => (limitada ? calcOcupacion(counts[j]! * tamano, capacidad[j]!) : null))],
        flujos: [],
        nacimientos: [],
        defunciones: [],
        llegadasExtranjero: [],
        llegadasRegiones: [],
        salidasRegion: [],
        saturadas: [],
        derrames: [],
        noAtendida: [],
      }
    : null

  const occBase = compact ? compact.replicaIdx * T * n : 0
  const satBase = compact ? compact.replicaIdx * Math.max(0, T - 1) * n : 0
  const totBase = compact ? compact.replicaIdx * T : 0
  if (compact) {
    compact.totales[totBase] = totalPersonas
    for (let j = 0; j < n; j++) {
      compact.ocupacion[occBase + j] = limitada ? calcOcupacion(counts[j]! * tamano, capacidad[j]!) : NaN
    }
  }

  // Precompute per-year densificar multipliers if any exist.
  const tieneDensificar = limitada && !!permisosAnuales && eventos.some((e) => e.tipo === 'densificar')
  const flujoMat = completo ? prep.flujoMat! : null
  const flujoIdx = completo ? prep.flujoIdx! : null

  for (let t = 0; t + 1 < T; t++) {
    const anio = p.anios[t]!
    const crisis = factor(eventos, 'crisis', anio)
    const ola = factor(eventos, 'ola_migratoria', anio)

    // 1. Capacity grows with building permits.
    if (limitada && permisosAnuales) {
      for (let j = 0; j < n; j++) {
        let m = 1
        if (tieneDensificar) {
          for (const e of eventos) if (e.tipo === 'densificar' && e.comuna === j && anio >= e.desde) m *= e.m
        }
        capacidad[j]! += permisosAnuales[j]! * ppv![j]! * m
      }
    }

    const defunciones = completo ? new Array<number>(n) : null
    const salidas = completo ? new Array<number>(n) : null
    const nacimientos = completo ? new Array<number>(n) : null

    // 2. Exact Multinomial draw per comuna via 3 sequential Binomial draws.
    let nBuscan = 0
    for (let i = 0; i < n; i++) {
      const cnt = counts[i]!
      P[i] = cnt * tamano
      const p1 = Math.max(0, Math.min(1, mult.mortalidad * tasasMort[i]!))
      const p2 = Math.max(0, Math.min(1 - p1, mult.salen_regiones * tasasSal[i]!))
      const p3 = Math.max(0, Math.min(1 - p1 - p2, Math.min(1, crisis * tasaSalida[i]!)))

      const nDies = cnt > 0 ? rng.binomial(cnt, p1) : 0
      const rem1 = cnt - nDies
      const p2Cond = p1 < 1 ? Math.min(1, p2 / (1 - p1)) : 0
      const nExits = rem1 > 0 ? rng.binomial(rem1, p2Cond) : 0
      const rem2 = rem1 - nExits
      const p3Cond = p1 + p2 < 1 ? Math.min(1, p3 / (1 - p1 - p2)) : 0
      const nMovers = rem2 > 0 ? rng.binomial(rem2, p3Cond) : 0
      const nStays = rem2 - nMovers

      if (defunciones) defunciones[i] = nDies * tamano
      if (salidas) salidas[i] = nExits * tamano
      ocupadasG[i] = cnt - nDies - nExits
      nextCounts[i] = nStays

      if (nBuscan + nMovers > buscan.length) {
        const grown = new Int16Array(Math.max(buscan.length * 2, nBuscan + nMovers + 512))
        grown.set(buscan.subarray(0, nBuscan))
        buscan = grown
      }
      for (let k = 0; k < nMovers; k++) buscan[nBuscan++] = i
    }

    // 3. Births: local groups in their comuna, even if it is full.
    for (let i = 0; i < n; i++) {
      const g = rng.poisson((mult.natalidad * tasasNat[i]! * P[i]!) / tamano)
      nextCounts[i]! += g
      ocupadasG[i]! += g
      if (nacimientos) nacimientos[i] = g * tamano
    }

    // 4. Arrivals from outside the region + per-year weight CDFs + initial room / availExtBit.
    let lambdaReg = 0
    let lambdaExt = 0
    let regBest = -1
    let regBestW = 0
    let extFijoBest = -1
    let extFijoBestW = 0
    let fullCount = 0
    let availExtTotal = 0
    if (modoRedes) {
      extBit.fill(0)
      extTotal = 0
      extBest = -1
      extBestWeight = 0
      for (let j = 0; j < n; j++) {
        const w = extWeights[j]!
        extTotal += w
        bitAdd(extBit, n, j, w)
        if (w > extBestWeight) {
          extBestWeight = w
          extBest = j
        }
      }
      if (limitada) availExtBit.fill(0)
    }

    for (let j = 0; j < n; j++) {
      const pj = P[j]!
      const wr = tasasLlegReg[j]! * pj
      regWeights[j] = wr
      lambdaReg += wr
      regCdf[j] = lambdaReg
      if (wr > regBestW) {
        regBestW = wr
        regBest = j
      }

      const we = tasasLlegExt[j]! * pj
      lambdaExt += we
      if (!modoRedes) {
        extWeights[j] = we
        extCdf[j] = lambdaExt
        if (we > extFijoBestW) {
          extFijoBestW = we
          extFijoBest = j
        }
      }

      const hasRoom = !limitada || capacidad[j]! - ocupadasG[j]! * tamano >= tamano ? 1 : 0
      room[j] = hasRoom
      if (hasRoom === 0) fullCount++
      else if (modoRedes && limitada) {
        const w = extWeights[j]!
        availExtTotal += w
        bitAdd(availExtBit, n, j, w)
      }
    }
    if (modoRedes && !limitada) availExtTotal = extTotal

    const nReg = rng.poisson((mult.llegan_regiones * crisis * lambdaReg) / tamano)
    const nExt = rng.poisson((mult.llegan_extranjero * crisis * ola * lambdaExt) / tamano)
    if (nBuscan + nReg + nExt > buscan.length) {
      const grown = new Int16Array(Math.max(buscan.length * 2, nBuscan + nReg + nExt + 512))
      grown.set(buscan.subarray(0, nBuscan))
      buscan = grown
    }
    if (nReg > 0) {
      buscan.fill(ORIGEN_REGION, nBuscan, nBuscan + nReg)
      nBuscan += nReg
    }
    if (nExt > 0) {
      buscan.fill(ORIGEN_EXTRANJERO, nBuscan, nBuscan + nExt)
      nBuscan += nExt
    }

    // 5. Destinations, in random order. An internal mover keeps its place until it settles
    //    elsewhere, so a failed search never pushes its comuna over capacity.
    if (nBuscan > 1) rng.barajar(buscan.subarray(0, nBuscan))

    const llegReg = completo ? new Array<number>(n).fill(0) : null
    const llegExt = completo ? new Array<number>(n).fill(0) : null
    let nFlujo = 0
    let derrames = 0
    let noAtendida = 0

    for (let k = 0; k < nBuscan; k++) {
      const b = buscan[k]!
      let jDest: number

      if (b >= 0) {
        if (fullCount === 0) {
          const tot = destTotal[b]!
          jDest = tot > 0 ? cdfFind(destCdf, b * n, n, rng.uniform() * tot) : -1
        } else {
          const mejor = destBest[b]!
          if (mejor >= 0 && room[mejor] === 0) derrames++
          jDest = fullCount === n ? -1 : cdfSampleAvail(destCdf, destWeights, b * n, destTotal[b]!, room, n, rng)
        }
      } else if (b === ORIGEN_REGION) {
        if (fullCount === 0) {
          jDest = lambdaReg > 0 ? cdfFind(regCdf, 0, n, rng.uniform() * lambdaReg) : -1
        } else {
          if (regBest >= 0 && room[regBest] === 0) derrames++
          jDest = fullCount === n ? -1 : cdfSampleAvail(regCdf, regWeights, 0, lambdaReg, room, n, rng)
        }
      } else {
        if (modoRedes) {
          if (fullCount === 0) {
            if (extTotal > 0) {
              const cand = bitFind(extBit, n, bitMaxPow, rng.uniform() * extTotal)
              jDest = extWeights[cand]! > 0 ? cand : sampleMasked(extWeights, 0, room, n, rng)
            } else {
              jDest = -1
            }
          } else {
            if (extBest >= 0 && room[extBest] === 0) derrames++
            if (fullCount === n) {
              jDest = -1
            } else if (availExtTotal > 0) {
              const cand = bitFind(availExtBit, n, bitMaxPow, rng.uniform() * availExtTotal)
              jDest = room[cand] === 1 && extWeights[cand]! > 0 ? cand : sampleMasked(extWeights, 0, room, n, rng)
            } else {
              jDest = sampleMasked(extWeights, 0, room, n, rng)
            }
          }
        } else {
          if (fullCount === 0) {
            jDest = lambdaExt > 0 ? cdfFind(extCdf, 0, n, rng.uniform() * lambdaExt) : -1
          } else {
            if (extFijoBest >= 0 && room[extFijoBest] === 0) derrames++
            jDest = fullCount === n ? -1 : cdfSampleAvail(extCdf, extWeights, 0, lambdaExt, room, n, rng)
          }
        }
      }

      if (jDest < 0) {
        noAtendida++
        if (b >= 0) nextCounts[b]!++
        continue
      }

      nextCounts[jDest]!++
      ocupadasG[jDest]!++
      if (limitada && room[jDest] === 1 && capacidad[jDest]! - ocupadasG[jDest]! * tamano < tamano) {
        room[jDest] = 0
        fullCount++
        if (modoRedes) {
          const w = extWeights[jDest]!
          availExtTotal -= w
          bitAdd(availExtBit, n, jDest, -w)
        }
      }

      if (b >= 0) {
        ocupadasG[b]! -= 1
        if (limitada && room[b] === 0 && capacidad[b]! - ocupadasG[b]! * tamano >= tamano) {
          room[b] = 1
          fullCount--
          if (modoRedes) {
            const w = extWeights[b]!
            availExtTotal += w
            bitAdd(availExtBit, n, b, w)
          }
        }
        if (flujoMat) {
          const key = b * n + jDest
          if (flujoMat[key] === 0) flujoIdx![nFlujo++] = key
          flujoMat[key]! += tamano
        }
      } else if (b === ORIGEN_REGION) {
        if (llegReg) llegReg[jDest]! += tamano
      } else {
        if (llegExt) llegExt[jDest]! += tamano
        const newStock = stock[jDest]! + tamano
        stock[jDest] = newStock
        if (modoRedes) {
          const oldW = extWeights[jDest]!
          const newW = (newStock + 1) ** phi
          const delta = newW - oldW
          extWeights[jDest] = newW
          extTotal += delta
          bitAdd(extBit, n, jDest, delta)
          if (limitada && room[jDest] === 1) {
            availExtTotal += delta
            bitAdd(availExtBit, n, jDest, delta)
          }
          if (newW > extBestWeight || (newW === extBestWeight && jDest < extBest)) {
            extBestWeight = newW
            extBest = jDest
          } else if (phi < 0 && jDest === extBest) {
            let bw = 0
            let bi = -1
            for (let m = 0; m < n; m++) {
              const wm = extWeights[m]!
              if (wm > bw) {
                bw = wm
                bi = m
              }
            }
            extBestWeight = bw
            extBest = bi
          }
        }
      }
    }

    // 6. Record the year and swap count buffers.
    const tmp = counts
    counts = nextCounts
    nextCounts = tmp

    if (compact) {
      let tot = 0
      const occOff = occBase + (t + 1) * n
      const satOff = satBase + t * n
      for (let j = 0; j < n; j++) {
        const pop = counts[j]! * tamano
        tot += pop
        if (limitada) {
          const cap = capacidad[j]!
          compact.ocupacion[occOff + j] = calcOcupacion(pop, cap)
          compact.saturadas[satOff + j] = cap - pop < tamano ? 1 : 0
        } else {
          compact.ocupacion[occOff + j] = NaN
        }
      }
      compact.totales[totBase + t + 1] = tot
    } else if (r) {
      const pob = new Array<number>(n)
      const occ = new Array<number | null>(n)
      const sat: number[] = []
      for (let j = 0; j < n; j++) {
        const pop = counts[j]! * tamano
        pob[j] = pop
        if (limitada) {
          const cap = capacidad[j]!
          occ[j] = calcOcupacion(pop, cap)
          if (cap - pop < tamano) sat.push(j)
        } else {
          occ[j] = null
        }
      }
      const flujos: { origen: number; destino: number; personas: number }[] = new Array(nFlujo)
      for (let f = 0; f < nFlujo; f++) {
        const key = flujoIdx![f]!
        flujos[f] = { origen: Math.floor(key / n), destino: key % n, personas: flujoMat![key]! }
        flujoMat![key] = 0
      }
      r.poblacion.push(pob)
      r.capacidad.push(Array.from(capacidad))
      r.ocupacion.push(occ)
      r.flujos.push(flujos)
      r.nacimientos.push(nacimientos!)
      r.defunciones.push(defunciones!)
      r.llegadasRegiones.push(llegReg!)
      r.llegadasExtranjero.push(llegExt!)
      r.salidasRegion.push(salidas!)
      r.saturadas.push(sat)
      r.derrames.push(derrames)
      r.noAtendida.push(noAtendida)
    }
  }

  // Save possibly-grown buffer back on workspace.
  prep.buscan = buscan
  return r
}

export function simular(p: ParametrosAbm, o: OpcionesAbm): ResultadoAbm {
  if (p.permisos_anuales && !p.personas_por_vivienda)
    throw new Error('permisos_anuales needs personas_por_vivienda to turn dwellings into persons')
  const prep = prepararAbm(p, true)
  return ejecutarCorrida(p, o, o.semilla, prep)!
}

function cuantil(ordenados: ArrayLike<number>, q: number): number {
  const x = (ordenados.length - 1) * q
  const a = Math.floor(x)
  const b = Math.min(a + 1, ordenados.length - 1)
  return ordenados[a]! + (ordenados[b]! - ordenados[a]!) * (x - a)
}

/** p10, p50 and p90 over `n` runs (seeds semilla, semilla + 1, …), per year and comuna and for the region. */
export function simularReplicas(p: ParametrosAbm, o: OpcionesAbm, replicas: number) {
  if (p.permisos_anuales && !p.personas_por_vivienda)
    throw new Error('permisos_anuales needs personas_por_vivienda to turn dwellings into persons')
  const prep = prepararAbm(p, true)
  const corridas: ResultadoAbm[] = new Array(replicas)
  for (let k = 0; k < replicas; k++) corridas[k] = ejecutarCorrida(p, o, o.semilla + k, prep)!

  const anios = p.anios.length
  const n = p.comunas.length
  const buf = new Float64Array(replicas)

  const total = { p10: new Array<number>(anios), p50: new Array<number>(anios), p90: new Array<number>(anios) }
  for (let t = 0; t < anios; t++) {
    for (let k = 0; k < replicas; k++) {
      const fila = corridas[k]!.poblacion[t]!
      let s = 0
      for (let i = 0; i < n; i++) s += fila[i]!
      buf[k] = s
    }
    buf.sort()
    total.p10[t] = cuantil(buf, 0.1)
    total.p50[t] = cuantil(buf, 0.5)
    total.p90[t] = cuantil(buf, 0.9)
  }

  const p10: number[][] = Array.from({ length: anios }, () => new Array<number>(n))
  const p50: number[][] = Array.from({ length: anios }, () => new Array<number>(n))
  const p90: number[][] = Array.from({ length: anios }, () => new Array<number>(n))
  for (let t = 0; t < anios; t++) {
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < replicas; k++) buf[k] = corridas[k]!.poblacion[t]![i]!
      buf.sort()
      p10[t]![i] = cuantil(buf, 0.1)
      p50[t]![i] = cuantil(buf, 0.5)
      p90[t]![i] = cuantil(buf, 0.9)
    }
  }
  return { p10, p50, p90, total, corridas }
}

/**
 * Slim multi-run path for Web Workers: skips building flow arrays and per-component histories,
 * emitting flat Float32Array/Uint8Array buffers suitable for zero-copy `postMessage` transfer.
 */
export function simularReplicasCompacto(p: ParametrosAbm, o: OpcionesAbm, replicas: number): SimulacionAbmCompacta {
  if (p.permisos_anuales && !p.personas_por_vivienda)
    throw new Error('permisos_anuales needs personas_por_vivienda to turn dwellings into persons')
  const n = p.comunas.length
  const anios = p.anios.length
  const pasos = Math.max(0, anios - 1)
  const ocupacion = new Float32Array(replicas * anios * n)
  const saturadas = new Uint8Array(replicas * pasos * n)
  const totales = new Float64Array(replicas * anios)
  const prep = prepararAbm(p, false)

  const compact: CompactOut = { ocupacion, saturadas, totales, replicaIdx: 0 }
  for (let k = 0; k < replicas; k++) {
    compact.replicaIdx = k
    ejecutarCorrida(p, o, o.semilla + k, prep, compact)
  }

  const buf = new Float64Array(replicas)
  const total = { p10: new Array<number>(anios), p50: new Array<number>(anios), p90: new Array<number>(anios) }
  for (let t = 0; t < anios; t++) {
    for (let k = 0; k < replicas; k++) buf[k] = totales[k * anios + t]!
    buf.sort()
    total.p10[t] = cuantil(buf, 0.1)
    total.p50[t] = cuantil(buf, 0.5)
    total.p90[t] = cuantil(buf, 0.9)
  }
  return { total, ocupacion, saturadas, n, anios, replicas }
}

/** Reconstructs lightweight `CorridaOcupacion[]` shells from a compact Worker payload. */
export function hidratarCompacta(c: SimulacionAbmCompacta): CorridaOcupacion[] {
  const { ocupacion, saturadas, n, anios, replicas } = c
  const pasos = Math.max(0, anios - 1)
  const out: CorridaOcupacion[] = new Array(replicas)
  for (let k = 0; k < replicas; k++) {
    const occ: (number | null)[][] = new Array(anios)
    const occBase = k * anios * n
    for (let t = 0; t < anios; t++) {
      const fila: (number | null)[] = new Array(n)
      const off = occBase + t * n
      for (let j = 0; j < n; j++) {
        const v = ocupacion[off + j]!
        fila[j] = Number.isNaN(v) ? null : v
      }
      occ[t] = fila
    }
    const sat: number[][] = new Array(pasos)
    const satBase = k * pasos * n
    for (let t = 0; t < pasos; t++) {
      const s: number[] = []
      const off = satBase + t * n
      for (let j = 0; j < n; j++) if (saturadas[off + j] === 1) s.push(j)
      sat[t] = s
    }
    out[k] = { ocupacion: occ, saturadas: sat }
  }
  return out
}

/** Occupancy of each comuna in year `t`, in percent of capacity, as a band over runs; null without a limit. */
export function bandaOcupacion(corridas: readonly CorridaOcupacion[], t: number): ({ p10: number; p50: number; p90: number } | null)[] {
  const n = corridas[0]?.ocupacion[t]?.length ?? 0
  const buf: number[] = []
  return Array.from({ length: n }, (_, i) => {
    buf.length = 0
    for (let k = 0; k < corridas.length; k++) {
      const v = corridas[k]!.ocupacion[t]![i]
      if (v !== null && v !== undefined) buf.push(v * 100)
    }
    if (buf.length === 0) return null
    buf.sort((a, b) => a - b)
    return { p10: cuantil(buf, 0.1), p50: cuantil(buf, 0.5), p90: cuantil(buf, 0.9) }
  })
}

/** Compact typed-array variant of `bandaOcupacion`. */
export function bandaOcupacionCompacta(c: SimulacionAbmCompacta, t: number): ({ p10: number; p50: number; p90: number } | null)[] {
  const { ocupacion, n, anios, replicas } = c
  const buf: number[] = []
  return Array.from({ length: n }, (_, i) => {
    buf.length = 0
    for (let k = 0; k < replicas; k++) {
      const v = ocupacion[(k * anios + t) * n + i]!
      if (!Number.isNaN(v)) buf.push(v * 100)
    }
    if (buf.length === 0) return null
    buf.sort((a, b) => a - b)
    return { p10: cuantil(buf, 0.1), p50: cuantil(buf, 0.5), p90: cuantil(buf, 0.9) }
  })
}

/** Comunas that saturated at least once by step `hasta` (exclusive), with how many runs did so; most frequent first. */
export function frecuenciaSaturacion(corridas: readonly CorridaOcupacion[], hasta: number): { comuna: number; corridas: number }[] {
  const veces = new Map<number, number>()
  for (const c of corridas) {
    const vistas = new Set<number>()
    const lim = Math.min(hasta, c.saturadas.length)
    for (let t = 0; t < lim; t++) for (const j of c.saturadas[t]!) vistas.add(j)
    for (const j of vistas) veces.set(j, (veces.get(j) ?? 0) + 1)
  }
  return [...veces].map(([comuna, k]) => ({ comuna, corridas: k })).sort((a, b) => b.corridas - a.corridas || a.comuna - b.comuna)
}

/** Compact typed-array variant of `frecuenciaSaturacion`. */
export function frecuenciaSaturacionCompacta(c: SimulacionAbmCompacta, hasta: number): { comuna: number; corridas: number }[] {
  const { saturadas, n, anios, replicas } = c
  const pasos = Math.max(0, anios - 1)
  const lim = Math.min(hasta, pasos)
  const counts = new Int32Array(n)
  const vistas = new Uint8Array(n)
  for (let k = 0; k < replicas; k++) {
    vistas.fill(0)
    const base = k * pasos * n
    for (let t = 0; t < lim; t++) {
      const off = base + t * n
      for (let j = 0; j < n; j++) {
        if (saturadas[off + j] === 1 && vistas[j] === 0) {
          vistas[j] = 1
          counts[j]!++
        }
      }
    }
  }
  const out: { comuna: number; corridas: number }[] = []
  for (let j = 0; j < n; j++) if (counts[j]! > 0) out.push({ comuna: j, corridas: counts[j]! })
  return out.sort((a, b) => b.corridas - a.corridas || a.comuna - b.comuna)
}

/** One comuna's occupancy band (percent of capacity) for every year of the runs. */
export function serieOcupacion(corridas: readonly CorridaOcupacion[], comuna: number): { p10: number[]; p50: number[]; p90: number[] } {
  const anios = corridas[0]?.ocupacion.length ?? 0
  const out = { p10: new Array<number>(anios), p50: new Array<number>(anios), p90: new Array<number>(anios) }
  const buf: number[] = []
  for (let t = 0; t < anios; t++) {
    buf.length = 0
    for (let k = 0; k < corridas.length; k++) {
      const v = corridas[k]!.ocupacion[t]?.[comuna]
      if (v !== null && v !== undefined) buf.push(v * 100)
    }
    if (buf.length === 0) {
      out.p10[t] = NaN
      out.p50[t] = NaN
      out.p90[t] = NaN
    } else {
      buf.sort((a, b) => a - b)
      out.p10[t] = cuantil(buf, 0.1)
      out.p50[t] = cuantil(buf, 0.5)
      out.p90[t] = cuantil(buf, 0.9)
    }
  }
  return out
}

/** Compact typed-array variant of `serieOcupacion`. */
export function serieOcupacionCompacta(c: SimulacionAbmCompacta, comuna: number): { p10: number[]; p50: number[]; p90: number[] } {
  const { ocupacion, n, anios, replicas } = c
  const out = { p10: new Array<number>(anios), p50: new Array<number>(anios), p90: new Array<number>(anios) }
  const buf: number[] = []
  for (let t = 0; t < anios; t++) {
    buf.length = 0
    for (let k = 0; k < replicas; k++) {
      const v = ocupacion[(k * anios + t) * n + comuna]!
      if (!Number.isNaN(v)) buf.push(v * 100)
    }
    if (buf.length === 0) {
      out.p10[t] = NaN
      out.p50[t] = NaN
      out.p90[t] = NaN
    } else {
      buf.sort((a, b) => a - b)
      out.p10[t] = cuantil(buf, 0.1)
      out.p50[t] = cuantil(buf, 0.5)
      out.p90[t] = cuantil(buf, 0.9)
    }
  }
  return out
}

/**
 * Map cuts for occupancy, percent of capacity. A comuna counts as full when less than one group
 * fits, so medians stay near or under 100 %; births can overfill a full comuna, so single runs
 * reach about 110 %. The runs span about 65–110 %, and the top level (over 99) holds the overfull.
 */
export const CORTES_OCUPACION: readonly number[] = [85, 90, 94, 97, 99]

/** Above this occupancy a comuna is close to full even if no run filled it yet. */
const CASI_LLENA = 97

/**
 * Status of a comuna from its median occupancy and how many runs filled it by the chosen year:
 * full when at least half of the runs did; may fill when some run did or it is above 97 %.
 */
export function estadoOcupacion(p50: number, vecesLlena: number, corridas: number): { estado: 'riesgo' | 'limite' | 'cumple'; titulo: string } {
  if (corridas > 0 && vecesLlena * 2 >= corridas) return { estado: 'riesgo', titulo: 'Llena' }
  if (vecesLlena > 0 || p50 > CASI_LLENA) return { estado: 'limite', titulo: 'Puede llenarse' }
  return { estado: 'cumple', titulo: 'Con espacio' }
}
