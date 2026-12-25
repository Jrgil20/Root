import type { Plugin } from 'vite'
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { IncomingMessage, ServerResponse } from 'node:http'

const aqui = path.dirname(fileURLToPath(import.meta.url))
const ejemplo = path.resolve(aqui, 'ejemplo/simulacion.json')
/** Salida del modelo (python -m experiments.simular). Si no existe, la app cae al ejemplo. */
const real = path.resolve(aqui, 'datos/simulacion.json')
/** La misma simulación corrida hasta 2040 (python -m experiments.simular --hasta 2040 --salida viz/datos/simulacion-15.json). */
const largo = path.resolve(aqui, 'datos/simulacion-15.json')

/** Sirve viz/ejemplo/simulacion.json como datos/ejemplo.json sin duplicarlo a mano. */
function servirEjemplo(): Plugin {
  const cache = new Map<string, { mtimeMs: number; size: number; buf: Buffer }>()
  const minificar = (ruta: string): Buffer => {
    const st = fs.statSync(ruta)
    const prev = cache.get(ruta)
    if (prev && prev.mtimeMs === st.mtimeMs && prev.size === st.size) return prev.buf
    const buf = Buffer.from(JSON.stringify(JSON.parse(fs.readFileSync(ruta, 'utf8'))))
    cache.set(ruta, { mtimeMs: st.mtimeMs, size: st.size, buf })
    return buf
  }
  const servirArchivo = (ruta: string) => (_req: IncomingMessage, res: ServerResponse, next: () => void) => {
    if (!fs.existsSync(ruta)) return next()
    try {
      const buf = minificar(ruta)
      res.setHeader('content-type', 'application/json; charset=utf-8')
      res.end(buf)
    } catch (e) {
      console.error(`Error al servir ${ruta}:`, e)
      res.statusCode = 500
      res.setHeader('content-type', 'application/json; charset=utf-8')
      res.end(JSON.stringify({ error: 'No se pudo leer el archivo JSON.' }))
    }
  }
  return {
    name: 'servir-ejemplo',
    configureServer(server) {
      server.middlewares.use('/datos/ejemplo.json', servirArchivo(ejemplo))
      server.middlewares.use('/datos/simulacion.json', servirArchivo(real))
      server.middlewares.use('/datos/simulacion-15.json', servirArchivo(largo))
    },
    generateBundle() {
      if (fs.existsSync(ejemplo)) {
        this.emitFile({ type: 'asset', fileName: 'datos/ejemplo.json', source: minificar(ejemplo) })
      }
      if (fs.existsSync(real)) {
        this.emitFile({ type: 'asset', fileName: 'datos/simulacion.json', source: minificar(real) })
      }
      if (fs.existsSync(largo)) {
        this.emitFile({ type: 'asset', fileName: 'datos/simulacion-15.json', source: minificar(largo) })
      }
    },
  }
}

export default defineConfig({
  base: './',
  plugins: [react(), servirEjemplo()],
  test: { include: ['src/**/*.test.ts'], environment: 'node' },
})
