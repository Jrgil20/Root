import { useEffect, useState, type ReactNode } from 'react'
import { safeUrl } from '../lib/format'
import {
  CLASE_MODO_FUENTE,
  ETIQUETA_MODO_FUENTE,
  FUENTES_FALLBACK,
  leerFuentes,
  type CatalogoFuentes,
} from '../lib/fuentes'
import type { DefPestana, DefSeccion, SeccionId } from '../lib/pestanas'
import type { Politica } from '../lib/types'

interface Props {
  pestana: DefPestana
  secciones: DefSeccion[]
  abierta: SeccionId | null
  onSeccion: (id: SeccionId) => void
  children: ReactNode
}

/**
 * Marco de una hoja: título y subtítulo que dicen de qué trata y, si tiene varias secciones,
 * un acordeón con una sola abierta. El contenido es el de la sección abierta.
 */
export function Hoja({ pestana, secciones, abierta, onSeccion, children }: Props) {
  return (
    <div className="hoja-marco">
      {pestana.titulo && (
        <header className="hoja-cabeza">
          <h2>{pestana.titulo}</h2>
          {pestana.subtitulo && <p>{pestana.subtitulo}</p>}
        </header>
      )}
      {secciones.length > 1 ? (
        <div className="acordeon">
          {secciones.map((s) => {
            const esta = s.id === abierta
            return (
              <section key={s.id} className={`pliegue${esta ? ' pliegue-abierto' : ''}`}>
                <h3>
                  <button type="button" aria-expanded={esta} aria-controls={`pliegue-${s.id}`} onClick={() => onSeccion(s.id)}>
                    <span>{s.titulo}</span>
                    <svg viewBox="0 0 12 8" aria-hidden="true">
                      <path d="M1 1.5 L6 6.5 L11 1.5" />
                    </svg>
                  </button>
                </h3>
                {esta && (
                  <div className="pliegue-cuerpo" id={`pliegue-${s.id}`}>
                    {children}
                  </div>
                )}
              </section>
            )
          })}
        </div>
      ) : (
        children
      )}
    </div>
  )
}

/** Quita las rutas internas del repo que algunas citas traen entre paréntesis: no le dicen nada a quien lee. */
const limpiarCita = (c: string | undefined): string => (c ?? '').replace(/\s*\((?:data|docs|results)\/[^)]*\)/g, '')

/** Bibliografía: fuentes de datos activas (con fechas, licencias y modo de actualización) y citas de cada plan. */
export function VistaFuentes({ politicas, fuentes }: { politicas: Politica[]; fuentes?: CatalogoFuentes | null }) {
  const [cargado, setCargado] = useState<CatalogoFuentes | null>(null)
  useEffect(() => {
    if (fuentes !== undefined) return
    let vivo = true
    fetch('datos/fuentes.json', { cache: 'no-cache', credentials: 'omit' })
      .then((r) => (r.ok ? r.json() : null))
      .then((raw) => {
        const parsed = leerFuentes(raw)
        if (vivo && parsed) setCargado(parsed)
      })
      .catch(() => undefined)
    return () => {
      vivo = false
    }
  }, [fuentes])

  const catalogo = fuentes ?? cargado ?? FUENTES_FALLBACK
  const activas = catalogo.fuentes.filter((f) => f.usaEnUi)
  const citas = politicas.filter((p) => p.cita)

  return (
    <div className="v-fuentes">
      <p className="nota">
        {catalogo.actualizacionDatos ? (
          <>
            Última descarga de datos: <b>{catalogo.actualizacionDatos}</b> ·{' '}
          </>
        ) : (
          'Catálogo básico · '
        )}
        Actualizar todo: <code>{catalogo.comandos.completo}</code> · Regenerar sin descargar: <code>{catalogo.comandos.offline}</code>
      </p>
      <ul className="fuentes">
        {activas.map((f) => {
          const url = safeUrl(f.url)
          const meta = [
            f.proveedor,
            f.periodo,
            f.descargado ? `descarga ${f.descargado}` : 'sin fecha registrada',
            f.licencia,
          ]
            .filter(Boolean)
            .join(' · ')
          return (
            <li key={f.id}>
              <b>
                {url ? (
                  <a href={url} target="_blank" rel="noopener noreferrer">
                    {f.nombre}
                  </a>
                ) : (
                  f.nombre
                )}
              </b>
              <span>
                <span className={`sello ${CLASE_MODO_FUENTE[f.modo]}`}>{ETIQUETA_MODO_FUENTE[f.modo]}</span>{' '}
                {meta}
              </span>
            </li>
          )
        })}
      </ul>
      {citas.length > 0 && (
        <details className="limites fuentes-planes">
          <summary>Normas y estudios detrás de cada plan ({citas.length})</summary>
          <ul className="fuentes">
            {citas.map((p) => {
              const url = safeUrl(p.url)
              return (
                <li key={p.id}>
                  <b>{p.nombre.replace(/\s*\((propuesta|ilustrativa)\)\s*$/i, '')}</b>
                  <span>
                    {url ? (
                      <a href={url} target="_blank" rel="noopener noreferrer">
                        {limpiarCita(p.cita)}
                      </a>
                    ) : (
                      limpiarCita(p.cita)
                    )}
                  </span>
                </li>
              )
            })}
          </ul>
        </details>
      )}
    </div>
  )
}
