import { useEffect, useRef, useState } from 'react'
import { MULTIPLICADORES_BASE } from './demografia'
import {
  hidratarCompacta,
  simularReplicasCompacto,
  type CorridaOcupacion,
  type Evento,
  type OpcionesAbm,
  type ParametrosAbm,
} from './mudanzasAbm'
import type { PedidoAbm, RespuestaAbm } from './abm.worker'

export interface SimulacionAbm {
  total: { p10: number[]; p50: number[]; p90: number[] }
  corridas: CorridaOcupacion[]
  tiempoMs?: number
}

export const REPLICAS_ABM = 20

const MAX_CACHE = 32

function normalizarEvento(e: Evento): Evento {
  if (e.tipo === 'densificar') return { tipo: e.tipo, comuna: e.comuna, desde: e.desde, m: e.m }
  return { tipo: e.tipo, desde: e.desde, anios: e.anios, m: e.m }
}

/**
 * Canonical JSON key containing only simulation-relevant fields (excludes UI-only fields such as
 * `activos` and ignores object key order).
 */
function claveCanonOpciones(opciones: OpcionesAbm): string {
  const mult = opciones.multiplicadores ?? MULTIPLICADORES_BASE
  const eventos = (opciones.eventos ?? []).map(normalizarEvento)
  return JSON.stringify({
    semilla: opciones.semilla,
    tamanoGrupo: opciones.tamanoGrupo ?? 250,
    modoExtranjero: opciones.modoExtranjero,
    multiplicadores: {
      natalidad: mult.natalidad,
      mortalidad: mult.mortalidad,
      llegan_regiones: mult.llegan_regiones,
      llegan_extranjero: mult.llegan_extranjero,
      salen_regiones: mult.salen_regiones,
    },
    eventos,
  })
}

interface PedidoPendiente {
  id: number
  pid: number
  params: ParametrosAbm
  opciones: OpcionesAbm
  cacheKey: string
}

/**
 * Runs `REPLICAS_ABM` runs of the moves simulation whenever the options change, in a Web Worker.
 * Lazily starts the worker only when `params` is non-null and caches results in memory so switching
 * tabs never discards or re-runs a completed simulation. Falls back to the main thread if needed.
 */
export function useSimulacionAbm(params: ParametrosAbm | null, opciones: OpcionesAbm) {
  const [resultado, setResultado] = useState<SimulacionAbm | null>(null)
  const [calculando, setCalculando] = useState(false)
  const worker = useRef<Worker | null>(null)
  const workerFallido = useRef(false)
  const ultimo = useRef(0)
  const cache = useRef(new Map<string, SimulacionAbm>())
  const paramIds = useRef(new WeakMap<ParametrosAbm, number>())
  const nextParamId = useRef(1)
  const resultadoParamId = useRef<number | null>(null)
  const pedidoPendiente = useRef<PedidoPendiente | null>(null)
  const cacheKeyPorPedido = useRef(new Map<number, string>())
  const claveOpciones = claveCanonOpciones(opciones)

  const guardarEnCache = (key: string, sim: SimulacionAbm) => {
    cache.current.set(key, sim)
    if (cache.current.size > MAX_CACHE) {
      const oldest = cache.current.keys().next().value
      if (oldest !== undefined) cache.current.delete(oldest)
    }
  }

  const correrSincrono = (p: ParametrosAbm, o: OpcionesAbm, cacheKey: string, id: number, pid: number) => {
    const t0 = performance.now()
    const compacta = simularReplicasCompacto(p, o, REPLICAS_ABM)
    const sim: SimulacionAbm = {
      total: compacta.total,
      corridas: hidratarCompacta(compacta),
      tiempoMs: performance.now() - t0,
    }
    guardarEnCache(cacheKey, sim)
    if (id !== ultimo.current) return
    pedidoPendiente.current = null
    resultadoParamId.current = pid
    setResultado(sim)
    setCalculando(false)
  }

  const manejarFalloWorker = () => {
    workerFallido.current = true
    worker.current?.terminate()
    worker.current = null
    cacheKeyPorPedido.current.clear()
    const pend = pedidoPendiente.current
    if (pend && pend.id === ultimo.current) {
      correrSincrono(pend.params, pend.opciones, pend.cacheKey, pend.id, pend.pid)
    }
  }

  useEffect(() => {
    return () => {
      ultimo.current++
      pedidoPendiente.current = null
      cacheKeyPorPedido.current.clear()
      worker.current?.terminate()
      worker.current = null
    }
  }, [])

  const obtenerWorker = (): Worker | null => {
    if (worker.current) return worker.current
    if (workerFallido.current) return null
    try {
      const w = new Worker(new URL('./abm.worker.ts', import.meta.url), { type: 'module' })
      w.onmessage = (e: MessageEvent<RespuestaAbm>) => {
        const { id, tiempoMs, ...compacta } = e.data
        const sim: SimulacionAbm = {
          total: compacta.total,
          corridas: hidratarCompacta(compacta),
          tiempoMs,
        }
        const key = cacheKeyPorPedido.current.get(id)
        cacheKeyPorPedido.current.delete(id)
        if (key) guardarEnCache(key, sim)
        if (id !== ultimo.current) return
        const pend = pedidoPendiente.current
        pedidoPendiente.current = null
        resultadoParamId.current = pend?.id === id ? pend.pid : null
        setResultado(sim)
        setCalculando(false)
      }
      w.onerror = () => manejarFalloWorker()
      w.onmessageerror = () => manejarFalloWorker()
      worker.current = w
      return w
    } catch {
      workerFallido.current = true
      return null
    }
  }

  useEffect(() => {
    if (!params) {
      ultimo.current++
      pedidoPendiente.current = null
      resultadoParamId.current = null
      setResultado(null)
      setCalculando(false)
      return
    }
    let pid = paramIds.current.get(params)
    if (pid === undefined) {
      pid = nextParamId.current++
      paramIds.current.set(params, pid)
    }
    const cacheKey = `${pid}:${claveOpciones}`
    const cached = cache.current.get(cacheKey)
    if (cached) {
      ultimo.current++
      pedidoPendiente.current = null
      resultadoParamId.current = pid
      setResultado(cached)
      setCalculando(false)
      return
    }

    if (resultadoParamId.current !== pid) {
      resultadoParamId.current = null
      setResultado(null)
    }

    const id = ++ultimo.current
    setCalculando(true)
    const w = obtenerWorker()
    if (w) {
      pedidoPendiente.current = { id, pid, params, opciones, cacheKey }
      cacheKeyPorPedido.current.set(id, cacheKey)
      const pedido: PedidoAbm = { id, params, opciones, replicas: REPLICAS_ABM }
      try {
        w.postMessage(pedido)
        return
      } catch {
        manejarFalloWorker()
        return
      }
    }
    correrSincrono(params, opciones, cacheKey, id, pid)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params, claveOpciones])

  return { resultado, calculando }
}
