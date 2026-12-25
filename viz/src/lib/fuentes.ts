/**
 * Catálogo unificado de fuentes y fechas de actualización (viz/public/datos/fuentes.json,
 * generado por `datos/viz/build_fuentes.py`). Archivo externo: se valida campo por campo.
 */
import { safeUrl } from './format'

export type ModoFuente = 'auto' | 'manual' | 'fijo'

export interface FuenteDato {
  id: string
  nombre: string
  proveedor: string
  url: string | null
  licencia: string
  periodo: string
  descargado: string | null
  modo: ModoFuente
  comando: string
  usaEnUi: boolean
  notas: string
}

export interface ComandosActualizacion {
  offline: string
  online: string
  completo: string
}

export interface CatalogoFuentes {
  generado: string | null
  actualizacionDatos: string | null
  comandos: ComandosActualizacion
  fuentes: FuenteDato[]
}

export const ETIQUETA_MODO_FUENTE: Record<ModoFuente, string> = {
  auto: 'Automática',
  manual: 'Manual',
  fijo: 'Snapshot',
}

export const CLASE_MODO_FUENTE: Record<ModoFuente, string> = {
  auto: 'sello-cumple',
  manual: 'sello-limite',
  fijo: 'sello-sin',
}

type Obj = Record<string, unknown>
const esObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const texto = (v: unknown, max = 300): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '')
const fechaIso = (v: unknown): string | null => {
  const s = texto(v, 10)
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null
}
const MODOS: readonly ModoFuente[] = ['auto', 'manual', 'fijo']
const esModo = (v: unknown): v is ModoFuente => typeof v === 'string' && (MODOS as readonly string[]).includes(v)

/** Respaldo estático mínimo si `datos/fuentes.json` aún no existe o falla su carga. */
export const FUENTES_FALLBACK: CatalogoFuentes = {
  generado: null,
  actualizacionDatos: null,
  comandos: {
    offline: 'make viz-data',
    online: 'make data-fetch',
    completo: 'make refresh',
  },
  fuentes: [
    {
      id: 'sinca',
      nombre: 'PM2,5 y viento (SINCA / MACAM)',
      proveedor: 'Ministerio del Medio Ambiente',
      url: 'https://sinca.mma.gob.cl/index.php/region/index/id/M',
      licencia: 'Datos públicos MMA',
      periodo: '2017–2024',
      descargado: null,
      modo: 'auto',
      comando: 'make data-fetch',
      usaEnUi: true,
      notas: 'PM2,5 medido por estación y rosa de vientos 2023.',
    },
    {
      id: 'retc',
      nombre: 'Emisiones de MP2,5 por comuna y fuente (RETC)',
      proveedor: 'Ministerio del Medio Ambiente',
      url: 'https://datosretc.mma.gob.cl',
      licencia: 'Datos abiertos MMA',
      periodo: '2017–2024',
      descargado: null,
      modo: 'auto',
      comando: 'make data-fetch',
      usaEnUi: true,
      notas: 'Emisiones por comuna y fuente; leña usa 2023.',
    },
    {
      id: 'ine-censo',
      nombre: 'Censos 2017 y 2024',
      proveedor: 'INE',
      url: 'https://censo2024.ine.gob.cl',
      licencia: 'CC BY-SA 4.0',
      periodo: '2017 y 2024',
      descargado: null,
      modo: 'manual',
      comando: '.venv/bin/python -m datos.censo.fetch_censo',
      usaEnUi: true,
      notas: 'Población, viviendas y matrices de migración.',
    },
    {
      id: 'cead',
      nombre: 'Delitos de mayor connotación social (DMCS)',
      proveedor: 'CEAD',
      url: 'https://cead.minsegpublica.gob.cl/estadisticas-delictuales/',
      licencia: 'Datos públicos CEAD',
      periodo: '2017–2024',
      descargado: null,
      modo: 'auto',
      comando: 'make data-fetch',
      usaEnUi: true,
      notas: 'Casos policiales por comuna.',
    },
    {
      id: 'dga-caudales',
      nombre: 'Caudales medios mensuales de ríos',
      proveedor: 'DGA, compilación (CR)2',
      url: 'https://www.cr2.cl/datos-de-caudales/',
      licencia: 'CC0',
      periodo: '1980–2017',
      descargado: null,
      modo: 'fijo',
      comando: '.venv/bin/python -m datos.dga.fetch_caudales',
      usaEnUi: true,
      notas: 'Snapshot (CR)2 versión 2018.',
    },
    {
      id: 'osm-rios',
      nombre: 'Trazado de ríos y esteros',
      proveedor: 'OpenFreeMap / OpenStreetMap',
      url: 'https://openfreemap.org',
      licencia: 'ODbL, © OpenStreetMap contributors',
      periodo: 'Snapshot teselas',
      descargado: null,
      modo: 'auto',
      comando: '.venv/bin/python -m datos.dga.rios_teselas',
      usaEnUi: true,
      notas: 'Cauces decodificados desde teselas vectoriales.',
    },
  ],
}

function leerFuente(raw: unknown): FuenteDato | null {
  if (!esObj(raw)) return null
  const id = texto(raw.id, 60)
  const nombre = texto(raw.nombre, 140)
  if (!id || !nombre) return null
  const modo: ModoFuente = esModo(raw.modo) ? raw.modo : 'fijo'
  return {
    id,
    nombre,
    proveedor: texto(raw.proveedor, 120),
    url: safeUrl(raw.url),
    licencia: texto(raw.licencia, 120),
    periodo: texto(raw.periodo, 80),
    descargado: fechaIso(raw.descargado),
    modo,
    comando: texto(raw.comando, 240),
    usaEnUi: raw.usa_en_ui !== false,
    notas: texto(raw.notas, 400),
  }
}

/** Valida `datos/fuentes.json`. null si el archivo no cumple el esquema mínimo. */
export function leerFuentes(raw: unknown): CatalogoFuentes | null {
  if (!esObj(raw) || !Array.isArray(raw.fuentes)) return null
  const fuentes = raw.fuentes.map(leerFuente).filter((f): f is FuenteDato => f !== null)
  if (fuentes.length === 0) return null
  const cmd = esObj(raw.comandos) ? raw.comandos : {}
  return {
    generado: fechaIso(raw.generado),
    actualizacionDatos: fechaIso(raw.actualizacion_datos),
    comandos: {
      offline: texto(cmd.offline, 80) || 'make viz-data',
      online: texto(cmd.online, 80) || 'make data-fetch',
      completo: texto(cmd.completo, 80) || 'make refresh',
    },
    fuentes,
  }
}
