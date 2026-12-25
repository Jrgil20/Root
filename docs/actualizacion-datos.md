# Guía de actualización de datos

Este documento explica cómo actualizar los insumos públicos del proyecto, regenerar todos los JSON que consume la interfaz (`viz/`) y verificar las fechas y licencias registradas en [`viz/public/datos/fuentes.json`](../viz/public/datos/fuentes.json).

## Comandos principales

| Objetivo | Comando | Qué hace |
|---|---|---|
| Regenerar todo offline (UI) | `make viz-data` | Reconstruye en orden exacto `simulacion.json`, `simulacion-15.json`, `demografia.json`, `demografia-15.json`, `licitaciones.json`, los JSON por comuna en `viz/public/datos/licitaciones/`, `inversion.json`, `inversion_proyectos.json`, `lena.json` y `fuentes.json`. |
| Descargar fuentes automáticas | `make data-fetch` | Ejecuta todos los scripts de descarga repetibles (acepta `LIC_DESDE` y `LIC_HASTA`, por defecto `2024-01` a `2024-12`). Al final imprime un recordatorio de las fuentes manuales o fijas. |
| Actualización completa | `make refresh` | Ejecuta `make data-fetch` seguido de `make viz-data`. |
| Solo catálogo de fuentes | `make fuentes` | Ejecuta `python3 -I datos/viz/build_fuentes.py` (solo biblioteca estándar) y actualiza `viz/public/datos/fuentes.json`. |

Ejemplo para descargar otro rango de licitaciones junto con el resto del pipeline:

```bash
make refresh LIC_DESDE=2025-01 LIC_HASTA=2025-12
```

## Tabla maestra de fuentes

| Fuente | Frecuencia típica | Modo | Comando | Archivo resultante | Riesgos / notas |
|---|---|---|---|---|---|
| **SINCA (MMA)** — PM2,5 y viento | Diaria / anual (validación) | `auto` | `.venv/bin/python -I datos/aire/fetch_sinca.py && .venv/bin/python -m datos.aire.fetch_viento` | `data/aire/pm25_*.csv`, `data/aire/viento_rosa_2023.csv` | Endpoint no documentado de SINCA; caché local en `data/raw/sinca/`. Borrar la caché para forzar re-descarga. Sin `manifest.json` propio (usa README y `fecha_descarga` de viento). |
| **RETC (MMA)** — Emisiones MP2,5 | Anual | `auto` | `.venv/bin/python datos/emisiones/build_emisiones.py` | `data/emisiones/pm25_por_comuna_fuente.csv` | Descarga desde CKAN usando UUIDs fijos (`6e214ccc-...`, `5607a220-...`, `2733b0f0-...`). El servidor devuelve `503` o trunca respuestas ocasionalmente. Si RETC cambia un recurso, actualizar el UUID en el script. |
| **INE Censos 2017 y 2024** | Decenal / republicaciones | `manual` | `.venv/bin/python -m datos.censo.fetch_censo` | `data/censo/*.csv` | Valida hashes SHA-256 fijos en `datos/censo/fetch_censo.py` y requiere `bsdtar` (`libarchive-tools` en Linux). El Censo 2017 se procesa desde ZIP/RAR de ~300 MB; si el INE republica tablas o publica microdatos/parquet de 2024, verificar totales antes de actualizar los hashes. |
| **INE Estadísticas Vitales** | Anual | `auto` | `.venv/bin/python -m datos.vitales.fetch_vitales` | `data/vitales/nacimientos_defunciones.csv` | Anuarios cuadro `1.2.2-04`. Cambios de formato de Excel entre años pueden requerir ajuste del parser. Sin `manifest.json` propio. |
| **MINVU** — Permisos de edificación | Anual (definitivos) | `auto` | `.venv/bin/python -m datos.vivienda.fetch_permisos` | `data/vivienda/permisos_vivienda.csv` | Solo años definitivos (hasta 2024). Un permiso no implica vivienda construida. Verificar términos de redistribución con MINVU. |
| **CEAD** — Delitos DMCS | Trimestral / anual | `auto` | `.venv/bin/python -m datos.seguridad.build_seguridad` | `data/seguridad/delitos_comuna_anio.csv` | Usa el endpoint POST no documentado del portal `cead.minsegpublica.gob.cl`. No mezclar grupos y subgrupos. Sin `manifest.json` propio. |
| **ECOS-Chile / SEREMI MMA** — PPDA RM | Puntual (revisión) | `fijo` | `.venv/bin/python -m datos.politicas.build_credibilidad` | `data/politicas/cumplimiento_ppda_capitulos.csv` | PDF único con corte al `2023-11-24` (`data/raw/politicas/2023_Informe-Revision-PPDA.pdf`). No contiene tabla medida por medida, solo conteos por capítulo. |
| **ARClim (MMA)** — Clima GCM y riesgo | Estático / baja | `auto` | `.venv/bin/python -m datos.arclim.fetch_arclim` | `data/arclim/series_*.csv.gz`, `data/arclim/componentes_comuna.csv`, `data/arclim/manifest.json` | 1.041 respuestas JSON cacheadas en `data/raw/arclim/`. La serie `spi` tiene vacíos de origen; los modelos tienen sesgo respecto a lo observado. |
| **DGA (MOP)** — Decretos de escasez | Eventual / mensual | `auto` | `.venv/bin/python -m datos.dga.fetch_decretos` | `data/dga/decretos_escasez_rm.csv`, `data/dga/manifest.json` | Lee dinámicamente el enlace al XLS histórico desde la página de DGA. Usa `escribir_manifiesto(..., merge=True)` para **no** borrar `caudales_rm` ni `rios_teselas` del mismo `manifest.json`. |
| **DGA / (CR)2** — Caudales medios | Snapshot fijo | `fijo` | `.venv/bin/python -m datos.dga.fetch_caudales` | `data/dga/caudales_rm_mensual.csv`, `data/dga/estaciones_caudal_rm.csv`, `viz/public/datos/caudales.json` | Snapshot `(CR)2` versión **2018** (sin años posteriores a feb-2018). El sitio exige `User-Agent` de navegador. La consulta Overpass de ríos suele dar *timeout*; usar `rios_teselas.py` como respaldo. |
| **OpenFreeMap / OpenStreetMap** — Ríos | Periódica (teselas) | `auto` | `.venv/bin/python -m datos.dga.rios_teselas` | `viz/public/geo/rios_rm.geojson`, `viz/public/datos/caudales.json` (campo `cauces`) | Decodifica teselas vectoriales MVT (sin dependencias externas) como alternativa a Overpass. Borrar `data/raw/dga/teselas/` para refrescar. Licencia ODbL. |
| **ChileCompra** — Licitaciones | Mensual | `auto` | `make licitaciones LIC_DESDE=2024-01 LIC_HASTA=2024-12` | `data/licitaciones/*.csv`, `data/licitaciones/manifest.json` | ZIP mensuales en Azure Blob (~270 MB por año), versionados con **Git LFS** en `data/raw/licitaciones/`. |
| **SEIA (SEA)** — Proyectos ambientales | Continua | `auto` | `.venv/bin/python -m datos.seia.fetch_seia` | `data/seia/proyectos_rm.csv`, `data/seia/manifest.json` | Endpoint JSON del buscador (región 13). Pide 100 filas cada 10 s y puede disparar desafío anti-bot ante ráfagas. Montos sin depurar ni deduplicar multicomunas. |
| **Coordinador Eléctrico** — Infotécnica | Continua (foto) | `auto` | `.venv/bin/python -m datos.energia.fetch_coordinador` | `data/energia/centrales_rm.csv`, `data/energia/subestaciones_rm.csv`, `data/energia/manifest.json` | Foto instantánea de activos en operación (sin historia). API pública no documentada (`api-infotecnica.coordinador.cl/v1/`). |
| **SUBDERE / SNIT** — Límites DPA | Esporádica | `manual` | `python3 -I datos/geo/build_comunas.py --shp <ruta>/COMUNAS_v1.shp --out viz/public/geo/comunas_rm.geojson` | `viz/public/geo/comunas_rm.geojson` | Requiere descargar y descomprimir manualmente `Limite_DPA_03082023.rar`. |
| **SMA (SNIFA)** — Sancionatorios *(no usada en UI)* | Diaria (Drive) | `auto` | `.venv/bin/python -m datos.sma.fetch_sancionatorios` | `data/sma/procesos_rm.csv`, `data/sma/manifest.json` | Descargada en el repo, pero actualmente **no** entra al modelo ni se muestra en la UI. El archivo proviene de Google Drive con ID fijo (`1hPEwmUFZpmD7xFbJy-kjhhzjplnUB1mH`) que puede cambiar o restringirse. |

## Integridad de manifiestos y fechas

- `datos/comun.py` ofrece `escribir_manifiesto(..., merge=True)` para fusionar nuevas entradas en `archivos` y metadatos sin sobrescribir otras claves hermanas del mismo `manifest.json` (por ejemplo, `caudales_rm` y `rios_teselas` dentro de `data/dga/manifest.json`).
- Los generadores offline (`experiments/simular.py`, `exportar_demografia.py`, `licitaciones_aporte.py`, `build_inversion.py`, `build_lena.py`) estampan la fecha real de generación (`generado`) en `meta`. En particular, `build_inversion.py` lee las fechas de descarga desde los `manifest.json` de `energia`, `seia` y `dga` en lugar de usar fechas fijas.
- `tests/test_fuentes_manifest.py` valida el esquema y las fechas ISO de `viz/public/datos/fuentes.json` y comprueba que `data/dga/manifest.json` conserve tanto decretos como caudales y teselas de ríos.
