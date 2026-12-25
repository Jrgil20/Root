import { useEffect, useRef, useState } from 'react'
import logoRoot from '../assets/logo-root.png'
import { pedirInterpretacion, VARIABLES_CASO, type Interpretacion } from '../lib/caso'
import { CASOS, casoDe, LARGO_CASO, leerCaso, prioridadesDe, type CasoId } from '../lib/onboarding'
import type { VariableCorta } from '../lib/variables'

export interface Busqueda {
  caso: CasoId
  /** peso de 0 a 10 por variable del índice (las simuladas y los indicadores) */
  prioridades: Record<string, number>
  /** id del rango elegido por variable simulada */
  rangos: Record<string, string>
  /** el caso en palabras de la persona; vacío si no escribió nada */
  contexto: string
  /** criterios del caso que esta versión no mide */
  sinDatos: string[]
  /**
   * Claude's reading of `contexto`, when the entry already asked for it: null if that call failed,
   * absent if nobody asked yet (the map then asks itself).
   */
  lectura?: Interpretacion | null
}

interface Props {
  variables: VariableCorta[]
  onListo: (b: Busqueda) => void
  /** Closes the dialog without changing the current case, priorities or ranges. */
  onCerrar?: () => void
  /** Where "Atrás" goes: the landing, when the simulator was opened from it. */
  inicio: string | null
  /** último año de la simulación cargada */
  hasta: number
  /** servidor-guia's /interpretar; null when no intermediary is configured. */
  urlCaso?: string | null
}

/**
 * Entrada en una sola pantalla: el caso en texto libre. De él salen el tipo de caso y el peso de cada
 * variable, sin más preguntas; quien quiera cambiarlos lo hace después con «Ajustar pesos».
 */
export function Onboarding({ variables, onListo, onCerrar, inicio, hasta, urlCaso = null }: Props) {
  const [contexto, setContexto] = useState('')
  const [pensando, setPensando] = useState(false)
  const hoja = useRef<HTMLDivElement>(null)
  const vivo = useRef(true)
  // Every profile grades all seven variables. Taking the ids from the profile list too keeps an indicator
  // whose file has not loaded yet from falling back to prioridadesDe's default of 5.
  const ids = [...new Set([...variables.map((v) => v.id), ...VARIABLES_CASO])]

  useEffect(() => {
    vivo.current = true
    hoja.current?.querySelector<HTMLElement>('textarea')?.focus()
    return () => {
      vivo.current = false
    }
  }, [])

  useEffect(() => {
    if (!onCerrar) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onCerrar()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onCerrar])

  const terminar = (texto: string, lectura?: Interpretacion | null) => {
    // Claude's profile wins; the keyword reading only fills in when Claude did not answer.
    const caso = casoDe(lectura?.perfil ?? (texto ? leerCaso(texto) : 'general'))
    onListo({
      caso: caso.id,
      prioridades: prioridadesDe(caso, ids),
      rangos: {},
      contexto: texto,
      sinDatos: texto ? caso.referencia.map((r) => r.nombre) : [],
      ...(lectura !== undefined && { lectura }),
    })
  }
  const entrar = () => {
    if (pensando) return
    const texto = contexto.trim()
    if (!urlCaso || !texto) return terminar(texto)
    // One call reads the case, with no follow-up questions; the map reuses that reading instead of
    // asking again.
    const caso = casoDe(leerCaso(texto))
    setPensando(true)
    void pedirInterpretacion(urlCaso, { caso: texto, perfil: caso.titulo, prioridades: prioridadesDe(caso, ids) }).then((r) => {
      if (!vivo.current) return
      setPensando(false)
      terminar(texto, r)
    })
  }

  return (
    <div className="onb" role="dialog" aria-modal="true" aria-label="Antes de empezar">
      <div className="onb-marco">
        <header className="onb-cabeza">
          <p className="onb-marca">
            <img src={logoRoot} alt="root" />
          </p>
        </header>

        <div className="onb-hoja" ref={hoja}>
          <h2>¿Qué quieres evaluar?</h2>
          <p className="onb-bajada">
            Cuéntalo con tus palabras. Con eso ordenamos las 52 comunas hasta {hasta}; los pesos se ajustan solos y puedes cambiarlos después.
          </p>
          <label className="onb-caso">
            <span className="solo-lector">Tu caso</span>
            <textarea
              value={contexto}
              maxLength={LARGO_CASO}
              rows={4}
              placeholder="Cuéntame qué quieres evaluar y para quién: ¿una vivienda o una empresa? ¿Hay niños, mayores o personas con asma?"
              onChange={(e) => setContexto(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  entrar()
                }
              }}
            />
            <span className="onb-cuenta" aria-hidden="true">
              {contexto.length} / {LARGO_CASO}
            </span>
          </label>
          <div className="onb-ejemplos">
            <span>Por ejemplo:</span>
            {CASOS.filter((c) => c.ejemplo).map((c) => (
              <button key={c.id} type="button" className="onb-chip" onClick={() => setContexto(c.ejemplo)}>
                {c.titulo}
              </button>
            ))}
          </div>
          <div className="onb-pie">
            {onCerrar ? (
              <button type="button" className="onb-volver" onClick={onCerrar}>
                Cancelar
              </button>
            ) : (
              inicio && (
                <a className="onb-volver" href={inicio}>
                  Atrás
                </a>
              )
            )}
            <button type="button" className="onb-seguir" onClick={entrar} disabled={pensando}>
              {pensando ? 'Leyendo tu caso…' : 'Ver el mapa'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
