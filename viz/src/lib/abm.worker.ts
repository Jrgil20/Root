/// <reference lib="webworker" />
/**
 * Runs the agent-based moves simulation off the main thread (viz/README.md: browser simulations
 * live in a Web Worker). Transfers only flat typed-array occupancy and saturation buffers zero-copy.
 */
import { simularReplicasCompacto, type OpcionesAbm, type ParametrosAbm, type SimulacionAbmCompacta } from './mudanzasAbm'

export interface PedidoAbm {
  id: number
  params: ParametrosAbm
  opciones: OpcionesAbm
  replicas: number
}

export interface RespuestaAbm extends SimulacionAbmCompacta {
  id: number
  tiempoMs: number
}

self.onmessage = (e: MessageEvent<PedidoAbm>) => {
  const { id, params, opciones, replicas } = e.data
  const t0 = performance.now()
  const r = simularReplicasCompacto(params, opciones, replicas)
  const msg: RespuestaAbm = { id, ...r, tiempoMs: performance.now() - t0 }
  self.postMessage(msg, [r.ocupacion.buffer, r.saturadas.buffer])
}
