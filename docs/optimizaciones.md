# Optimizaciones, flujo de entrada y actualización de datos

Resumen técnico de los cambios aplicados para acelerar el simulador Monte Carlo, eliminar animaciones innecesarias al iniciar y dejar trazable y reproducible la actualización de datos.

## 1. Flujo de entrada y animaciones

### Landing (`web/`)
- **Intro solo en la primera visita**: `web/src/App.tsx` guarda `root:intro-vista = "1"` en `localStorage` la primera vez que se muestra la animación de scroll (`root.` → raíces → globo). En las visitas siguientes no se montan `.intro-spacer`, `.logo-layer`, el canvas de raíces ni `ScrollHint`, y el hero con el globo aparece de inmediato (`body.sim-on`).
  - `?intro`: fuerza mostrar la intro aunque ya se haya visto.
  - `?directo`: omite la intro aunque sea la primera visita.
- **Entrada instantánea al simulador**: `web/src/simulador.ts` navega a `simulador/` en **0 ms** (antes esperaba 1.560 ms por el velo de salida `800 + 700 + 60 ms`). También se eliminó el listener muerto `intro-fin`.
- **Sin navegación accidental con la rueda**: `web/src/simulator/Simulator.tsx` bloquea el zoom manual en el globo sin redirigir accidentalmente al rozar el scroll hacia arriba; se entra solo con el botón **Entrar al simulador**.
- **Sin trabajo muerto en producción**: `web/src/simulator/engine.js` dejó de descargar `detail.js` (~2,3 MB de `w50.json`, `osm.json` y `poi.json`), de decodificar 62.777 calles OSM en el hilo principal (~32 ms), de lanzar `simulation.worker.js` (~309 ms para un panel oculto con `display: none`) y de correr el loop `rAF` infinito de 60 fps del globo (ahora usa un canvas base cacheado en memoria y queda en **0 fps** en reposo).
- **Otros ajustes en `web/`**: `GLOBE_FADE_MS = 0`, `REVERSE_MS = 300`, `font-display: swap`, `roots.ts` agrupa trazos por cubetas de grosor/opacidad (`2.404 moveTo / 3.155 lineTo` → `34 stroke()` + `30 fill()`) y soporta cambios de `devicePixelRatio`; `intro.ts` respeta `prefers-reduced-motion` y cancela `reopen()` si el componente se desmonta; `engine.js` corrige el wrap de módulo negativo y la precisión de `baseKey` por zoom e `intro.tint`.

### Simulador (`viz/`)
- **Ventana de chat directa y sin splash**: `viz/src/components/Cargando.tsx` se eliminó por completo (forzaba `MIN_PASO_MS = 900` por paso con pasos fijos `listo: true`, ~4,1–5,0 s de espera artificial). `viz/src/App.tsx` abre directo la ventana de chat (`Onboarding`: *¿Qué quieres evaluar?*) con **0 ms** de animación, botón **Cancelar** y tecla `Escape` para cerrar sin perder el estado, además de `?directo` para entrar directo al mapa y botón **Personalizar caso** en el encabezado.
- **Animaciones decorativas eliminadas**: `viz/src/tokens.css` fija `--t-capa: 0ms`; `viz/src/styles.css` elimina `@keyframes` y animaciones (`pegar`, `escena-entra`, `onb-velo`, `onb-entra`, `guia-entra`, `guia-late`, `rio-corre`, `estacion-late`) y deja las transiciones de foco/hover en `100 ms`.
- **Mapas sin esperas**: `MapaPapel.tsx` encuadra sin interpolación de 750 ms ni stagger `--d`; `MapaRelieve.tsx` pinta colores y caudales directo con `jumpTo` y sin loop `rAF` de 55 ms; `Mapa.tsx` elimina el reintento duplicado offline de `ESTILO_LINEA` y baja el timeout de `8 s` a `3,5 s`.

## 2. Rendimiento Monte Carlo y carga

### ABM de mudanzas y helpers (`viz/`)
- **`viz/src/lib/mudanzasAbm.ts` + `viz/src/lib/prng.ts`**:
  - El loop por agente (~7,4M–10M iteraciones por lote de 20 réplicas) se reemplazó por descomposición **Multinomial exacta** (`binomial` con semilla: `BINV` para `np < 12` y `BTRS` para `np >= 12`, con guards contra `NaN`, no finitos y `logq === 0`).
  - Llegadas extranjeras en modo `redes` con doble **árbol Fenwick (BIT)** (`extBit` y `availExtBit`) reconstruido una vez por año para evitar deriva de coma flotante.
  - `serieOcupacion()` ordena únicamente la comuna consultada en vez de las 52 comunas.
  - `leerParametrosAbm()` valida `phi` finito y vectores no negativos; `hidratarCompacta()` distingue `cap === 0` de capacidad ilimitada.
- **Web Worker zero-copy (`abm.worker.ts`, `useSimulacionAbm.ts`)**:
  - `simularReplicasCompacto()` transfiere solo `Float32Array` (`ocupacion`) y `Uint8Array` (`saturadas`) mediante transferables zero-copy.
  - Instanciación diferida del worker, caché en memoria con clave canónica (sin `activos` ni sensibilidad al orden de propiedades), limpieza en unmount, manejo de `onerror`/`onmessageerror` con fallback síncrono y limpieza de resultados previos al cambiar de horizonte `10↔15` o cuando `params === null`.
- **`VistaMudanzas.tsx`**: memoización con `useMemo` de `frecuenciaSaturacion` y `serieOcupacion`.
- **Carga de arranque**: `viz/vite.config.ts` minifica y cachea (por `mtimeMs` + `size`, con `try/catch`) `simulacion.json`, `simulacion-15.json` y `ejemplo.json`. `viz/src/lib/load.ts` y `Hoja.tsx` mantienen `cache: 'no-cache'` consistente para reflejar actualizaciones tras `make refresh` / `make viz-data`.
- **Otros helpers**: `aguaSim.ts` unifica el cálculo de racha crítica en una sola pasada y reutiliza el buffer `Float64Array`; `riesgo.ts` pasa `riesgoPorPosicion` de $O(N^2)$ a $O(N \log N)$; `proyeccion.ts` reemplaza `.map().join()` anidados por loops planos; `validate.ts` elimina la doble llamada a `validarOrigenAire`.

### Motor Python (`core/` y `experiments/`)
- **`core/credibilidad.py`**: `@cache` en `_label_key`, `scipy.special.betaincinv` en lugar de `stats.beta.ppf` (con validación `a > 0, b > 0` y fallback puntual a `scipy.stats.beta.ppf` si un extremo no es finito), cortocircuito en `theta ∈ {0, 1}` y caché CRN de normales latentes.
- **`core/ciclo.py`**: `AirModel` vectorizado en un solo matmul BLAS con validación de `source_idx` y `air._check(initial.emissions)`.
- **`core/seguridad.py`**: reutiliza `baseline()` precomputado (antes se recalculaba 3×), indexación booleana dispersa de vecinos y validación previa de `rho`/`n_years`.
- **`core/clima.py`**: lectura vectorizada sin `itertuples()`, `cumsum` + `searchsorted` (guardado con `isfinite`) y cuantiles ponderados exactos sobre las 19 corridas únicas (`_weighted_quantiles`, validando pesos enteros no negativos y `q ∈ [0, 1]`).
- **`experiments/simular.py`**: JSON compacto (`separators=(",", ":")`), fecha `meta.generado`, caché de `mixture_summary` y fix de `OUTPUT.relative_to(ROOT)` cuando `--salida` apunta fuera del repositorio.
- **`experiments/validar.py` y `calibrar_aire.py`**: caché de solo lectura para emisiones 2017 (antes se leían 8×) y caché de matriz de distancias por `tuple(stations.ids)` (antes se recalculaba 7×).
- **`experiments/replicate.py`**: soporte opcional de `max_workers` con `ProcessPoolExecutor`.

### Benchmarks medidos

| Componente | Antes | Después | Mejora |
| --- | ---: | ---: | ---: |
| ABM `viz/` · `10y` `redes` · 20 réplicas | `944,99 ms` | **`43,22 ms`** | **21,9×** |
| ABM `viz/` · `10y` `fijo` · 20 réplicas | `595,32 ms` | **`36,21 ms`** | **16,4×** |
| ABM `viz/` · `15y` `redes` · 20 réplicas | `985,47 ms` | **`56,46 ms`** | **17,5×** |
| ABM `viz/` · `15y` `fijo` · 20 réplicas | `863,74 ms` | **`48,56 ms`** | **17,8×** |
| ABM `viz/` · `10y` `redes` · 100 réplicas | `5.469,5 ms` | **`210,4 ms`** | **26,0×** |
| `serieOcupacion` (`viz/`) | `2,18–2,75 ms` | **`0,060–0,066 ms`** | **35×–43×** |
| Payload worker (`10y` / `15y`) | `6,3 MB` / `8,4 MB` | **`65 KB` / `85 KB`** | **95×–97× menor** |
| `simulacion.json` (`viz/` y Python) | `2,64 MB` | **`1,17–1,19 MB`** | **−55%** |
| `simulacion-15.json` (`viz/`) | `3,04 MB` | **`1,39 MB`** | **−54,4%** |
| `experiments.simular` (Python) | `~15 s` (`make simulate`) | **`4,20 s`** (solo `simular`) | JSON −55%, paridad exacta |
| `web/src/simulator/model.js` | `318,83 ms` | **`78,14 ms`** | **4,08×** (y ya no corre en landing) |
| Salida `web/` → `simulador/` | `1.560 ms` | **`0 ms`** | Instantáneo |
| Splash `Cargando` (`viz/`) | `4.120–5.020 ms` | **`0 ms`** | Eliminado |

## 3. Pipeline y transparencia de actualización de datos

- **Bug de sobrescritura corregido**: `datos/comun.py` (`merge=True`) y `datos/dga/fetch_decretos.py` ya no borran las entradas de caudales y ríos de `data/dga/manifest.json`; si el JSON existente está corrupto o no es objeto, falla en voz alta.
- **Fechas reales**: `experiments/simular.py`, `experiments/exportar_demografia.py`, `experiments/licitaciones_aporte.py` y `datos/viz/build_lena.py` estampan `meta.generado`; `datos/viz/build_inversion.py` lee fechas ISO estrictas desde `data/{energia,seia,dga}/manifest.json` sin fallback cruzado ni `"2026-11-21 (foto)"` fijo.
- **Catálogo unificado**: `datos/viz/build_fuentes.py` genera `viz/public/datos/fuentes.json` (16 fuentes: 15 activas en UI + `sma` documentada como inactiva).
- **Comandos únicos en `Makefile`**: `make data-fetch`, `make viz-data`, `make refresh` y `make fuentes` (detalle completo por fuente en [`docs/actualizacion-datos.md`](actualizacion-datos.md)).
- **UI transparente**: `viz/src/lib/fuentes.ts`, `VistaFuentes` (`Hoja.tsx`, contraste corregido en `.fuentes > li > span`), fecha `Datos YYYY-MM-DD` en el encabezado (`App.tsx`), fuente/descarga/licencia en `VistaAgua.tsx` y año dinámico en `VistaAportes.tsx`.
- **Guardia de regresión**: `tests/test_fuentes_manifest.py` cubre esquema de `fuentes.json`, preservación de `data/dga/manifest.json`, `merge=True` con JSON corrupto, validación ISO y `osm-rios`.

## 4. Verificación

- `cd viz && npm run typecheck && npm test && npm run build`: **0 errores**, **29/29 archivos · 295/295 tests OK**.
- `cd web && npm run build`: **0 errores** (`dist/` + `dist/simulador/`).
- `.venv/bin/python -m pytest -q`: **339/339 passed**.
- `.venv/bin/ruff check` sobre todos los archivos Python modificados: **All checks passed!**
- Smoke test en navegador de `/` y `/simulador/`: sin errores de consola, entrada directa al hero tras la primera visita, ventana de chat inmediata con **Cancelar** / `Escape`, `VistaFuentes` legible con 15 fuentes, `Mudanzas` rápido y metadatos DGA/(CR)2 en `Agua`.

## 5. Qué se sacrificó y en qué difiere de la versión entregada (`01ec032`)

Comparación directa entre la versión entregada al hackatón (`01ec032`) y `main` tras las optimizaciones (`606aef2`):

| Aspecto | Entregado (`01ec032`) | Actual (`main`) | Qué se sacrificó / impacto |
| --- | --- | --- | --- |
| **Intro de scroll en `web/`** | `200vh` en cada carga | Solo 1.ª visita (`localStorage` `root:intro-vista`; `?intro` la repite, `?directo` la salta) | Quien vuelve no ve la animación de entrada; en navegación privada sin almacenamiento se salta. |
| **Salida `web/` → `simulador/`** | Velo + vuelo de `1.560 ms`; también se disparaba con scroll hacia arriba / pinch | Navegación directa en `0 ms` solo desde **Entrar al simulador** | Se pierde la transición animada y el disparo por rueda (evita salidas accidentales). |
| **Carga de `web/`** | Descargaba `detail.js` (`~2,3 MB`), decodificaba 62.777 calles OSM (`~32 ms`), corría worker (`~309 ms`) y globo a `60 fps` | Nada de eso se carga ni ejecuta; globo cacheado a `0 fps` en reposo | El panel oculto legacy con calles OSM quedó desconectado *(los archivos fuente de `~2,3 MB` siguen en el repo, fuera de `web/dist`)*. |
| **Tipografía en `web/`** | `font-display: block` | `font-display: swap` | En redes muy lentas el logo `root.` puede cambiar brevemente de tipografía al cargar Figtree. |
| **Splash y animaciones en `viz/`** | `Cargando.tsx` (`4.120–5.020 ms`), `SALIDA_MS = 520 ms`, `pegar`/`escena-entra`/`onb-entra`/`guia-late`, pulso en estaciones, brillo en ríos, `easeTo` y `--t-capa: 320 ms` | Sin `Cargando`, `--t-capa: 0ms`, `jumpTo`, ríos/estaciones estáticos y hover/foco en `100 ms` | Menos ornamento visual: sin animación de dibujo inicial, sin vuelo suave al cambiar de río ni brillo en el agua. |
| **Ventana de chat (`Onboarding` en `viz/`)** | Sin `Cancelar` ni `Escape` | Abre directo sin splash, con **Cancelar** / `Escape` sin borrar el estado y `?directo` para saltarla | — (mejora sin pérdida funcional). |
| **Fallback offline del mapa** | 2 intentos × `8 s` (`16 s`) | 1 intento × `3,5 s` | Con internet muy inestable puede pasar antes al mapa local/plano. |
| **ABM `viz/` — secuencia PRNG** | Loop por agente (`~7,4M–10M` iteraciones) | Multinomial (`binomial`) + doble árbol Fenwick | **Misma distribución** y determinismo por semilla *desde ahora*, pero **no reproduce bit a bit** la trayectoria de `01ec032` para una misma semilla (`100` réplicas: `z = +1,70` en `redes`, `z = −0,47` en `fijo`; dif. media p50 `0,04–0,15 pp`). |
| **ABM `viz/` — payload del worker** | Todo `ResultadoAbm` (`6,3 MB` / `8,4 MB` en `number` de 64 bits) | `simularReplicasCompacto()`: solo `ocupacion` (`Float32Array`, ~7 dígitos) y `saturadas` (`Uint8Array`) (`65 KB` / `85 KB` zero-copy) | Ya no viajan `flujos` individuales (`origen → destino`), nacimientos, defunciones ni población absoluta. Hoy la UI no los usa; si se necesitan, `simularReplicas()` completo sigue existiendo (`~61–70 ms`). |
| **ABM `viz/` — fallback y legibilidad** | Sin Web Worker corría `6` réplicas; código simple | Corre `20` réplicas (coincide con el texto de la UI) y código más técnico (`BINV`/`BTRS`, doble Fenwick, buffers reutilizables) | Mayor complejidad de mantenimiento en `mudanzasAbm.ts`, aunque el fallback sigue siendo mucho más rápido (`~36–56 ms` vs `223–365 ms`). |
| **Motor legacy `web/src/simulator/model.js`** | Box-Muller y `src` como `Array` | Marsaglia polar y `src` como `Float64Array` | Cambia la secuencia exacta por semilla (misma distribución `N(0,1)`) y `Array.isArray(src)` pasa a `false` (no entra al bundle de producción). |
| **Python — `clima.degdays_above_25`** | Bucles + `round()` | `cumsum` + cuantiles ponderados + `np.round()` | **192 celdas** cambian en `±0,1` por reasociación `~1e-14` en bordes de redondeo. Aire, seguridad, hogares, aportes, promesas y trayectorias: **0 diferencias**. |
| **Python — JSON y `meta.generado`** | `indent=1` (`2,64 MB`), sin fecha de generación | Compacto (`separators=(",", ":")`, `1,17–1,19 MB`) con `meta.generado` | Futuros diffs de git de `simulacion.json` quedan en una sola línea, y dos corridas en días distintos difieren en `meta.generado`. |
| **Benchmark de `experiments.simular`** | `make simulate` completo documentado en `~15 s` *(sin medición aislada de `simular.py` antes del cambio)* | `experiments.simular`: **`4,20 s`** | Sin línea base aislada pre-cambio porque `numpy`/`scipy`/`pandas` no estaban instalados al inicio en la VM. |
| **Datos y `VistaFuentes`** | 7 fuentes fijas sin fechas ni enlaces; `data/dga/manifest.json` podía sobrescribirse | 15 fuentes activas desde `fuentes.json` con enlaces, licencias, badges y comandos `make refresh` / `make viz-data`; `merge=True` falla ruidoso ante JSON corrupto | `RETC` y `SUBDERE` siguen mostrando `sin fecha registrada` hasta contar con `manifest.json` propio. |

### Qué no se sacrificó
- Las **500 réplicas** del modelo Python por escenario.
- La **validación fuera de muestra** ni el contrato de `docs/plan-comunas.md`.
- La **reproducibilidad por semilla** dentro de la versión actual.
- La cobertura de pruebas: **`295/295`** en Vitest y **`339/339`** en pytest.

