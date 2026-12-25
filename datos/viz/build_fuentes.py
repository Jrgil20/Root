"""Construye viz/public/datos/fuentes.json: catálogo unificado de fuentes y artefactos de la UI.

Entradas (solo lectura, biblioteca estándar de Python):
  - data/*/manifest.json          (fechas de descarga, URLs y metadatos de fuentes con manifiesto)
  - data/*/README.md              (fechas y notas de fuentes sin manifest.json)
  - data/*/*.csv                  (rango mínimo/máximo de años donde corresponde)
  - viz/datos/{simulacion,simulacion-15,licitaciones}.json
  - viz/public/datos/{demografia,demografia-15,caudales,inversion,inversion_proyectos,lena}.json

Uso (desde la raíz del repo):  python3 -I datos/viz/build_fuentes.py
"""
from __future__ import annotations

import csv
import json
import re
import sys
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / "data"
VIZ_DATOS = ROOT / "viz" / "datos"
VIZ_PUBLIC_DATOS = ROOT / "viz" / "public" / "datos"
OUT = VIZ_PUBLIC_DATOS / "fuentes.json"

ISO_DATE_RE = re.compile(r"\b(\d{4}-\d{2}-\d{2})\b")
README_DATE_RE = re.compile(
    r"(?:descarga(?:\s+realizada)?|fecha\s+de\s+descarga)[^\n\d]{0,25}(\d{4}-\d{2}-\d{2})",
    re.IGNORECASE,
)


def _leer_json(ruta: Path) -> dict | None:
    if not ruta.exists():
        return None
    try:
        datos = json.loads(ruta.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    return datos if isinstance(datos, dict) else None


def _fecha_iso_valida(valor: object) -> str | None:
    if not isinstance(valor, str):
        return None
    m = ISO_DATE_RE.search(valor)
    if not m:
        return None
    cand = m.group(1)
    try:
        date.fromisoformat(cand)
    except ValueError:
        return None
    return cand


def _fecha_manifiesto(manifiesto: dict | None, *, solo_patron: str | None = None) -> str | None:
    if not manifiesto:
        return None
    archivos = manifiesto.get("archivos")
    fechas: list[str] = []
    if isinstance(archivos, dict):
        for clave, entrada in archivos.items():
            if not isinstance(entrada, dict):
                continue
            if solo_patron is not None and solo_patron not in clave.lower():
                continue
            f = _fecha_iso_valida(entrada.get("descargado"))
            if f:
                fechas.append(f)
    if not fechas and solo_patron is None:
        f_gen = _fecha_iso_valida(manifiesto.get("generado"))
        if f_gen:
            fechas.append(f_gen)
    return max(fechas) if fechas else None


def _fecha_readme(ruta: Path) -> str | None:
    if not ruta.exists():
        return None
    try:
        texto = ruta.read_text(encoding="utf-8")
    except OSError:
        return None
    m = README_DATE_RE.search(texto)
    if m:
        return _fecha_iso_valida(m.group(1))
    return None


def _fecha_csv_columna(ruta: Path, columna: str) -> str | None:
    if not ruta.exists():
        return None
    try:
        with ruta.open(encoding="utf-8-sig", newline="") as fh:
            fechas = [f for fila in csv.DictReader(fh) if (f := _fecha_iso_valida(fila.get(columna)))]
    except OSError:
        return None
    return max(fechas) if fechas else None


def _rango_anios_csv(ruta: Path, columna: str) -> str | None:
    if not ruta.exists():
        return None
    min_a: int | None = None
    max_a: int | None = None
    try:
        with ruta.open(encoding="utf-8-sig", newline="") as fh:
            for fila in csv.DictReader(fh):
                bruto = (fila.get(columna) or "").strip()
                if len(bruto) >= 4 and bruto[:4].isdigit():
                    anio = int(bruto[:4])
                    if 1900 <= anio <= 2100:
                        min_a = anio if min_a is None else min(min_a, anio)
                        max_a = anio if max_a is None else max(max_a, anio)
    except OSError:
        return None
    if min_a is None or max_a is None:
        return None
    return str(min_a) if min_a == max_a else f"{min_a}–{max_a}"


def _rango_anios_json(meta: dict | None, campo: str = "anios") -> str | None:
    if not meta:
        return None
    anios = meta.get(campo)
    if isinstance(anios, list) and len(anios) >= 2 and all(isinstance(x, int) for x in anios):
        return f"{anios[0]}–{anios[-1]}"
    return None


def _escanear_manifiestos() -> dict[str, dict]:
    out: dict[str, dict] = {}
    if not DATA.exists():
        return out
    for ruta in sorted(DATA.glob("*/manifest.json")):
        datos = _leer_json(ruta)
        if datos is not None:
            out[ruta.parent.name] = datos
    return out


def _escanear_artefactos() -> list[dict]:
    espec = [
        ("viz/datos/simulacion.json", VIZ_DATOS / "simulacion.json"),
        ("viz/datos/simulacion-15.json", VIZ_DATOS / "simulacion-15.json"),
        ("viz/datos/licitaciones.json", VIZ_DATOS / "licitaciones.json"),
        ("viz/public/datos/demografia.json", VIZ_PUBLIC_DATOS / "demografia.json"),
        ("viz/public/datos/demografia-15.json", VIZ_PUBLIC_DATOS / "demografia-15.json"),
        ("viz/public/datos/caudales.json", VIZ_PUBLIC_DATOS / "caudales.json"),
        ("viz/public/datos/inversion.json", VIZ_PUBLIC_DATOS / "inversion.json"),
        ("viz/public/datos/inversion_proyectos.json", VIZ_PUBLIC_DATOS / "inversion_proyectos.json"),
        ("viz/public/datos/lena.json", VIZ_PUBLIC_DATOS / "lena.json"),
    ]
    artefactos: list[dict] = []
    for rel, ruta in espec:
        datos = _leer_json(ruta)
        if not datos:
            continue
        meta = datos.get("meta") if isinstance(datos.get("meta"), dict) else datos
        generado = _fecha_iso_valida(meta.get("generado"))
        descargado = _fecha_iso_valida(meta.get("descarga") or meta.get("descargado"))
        periodo = meta.get("periodo")
        if isinstance(periodo, list) and len(periodo) == 2:
            periodo_txt = f"{periodo[0]}–{periodo[1]}"
        elif isinstance(periodo, str):
            periodo_txt = periodo
        else:
            periodo_txt = _rango_anios_json(meta) or (
                str(meta["anio"]) if isinstance(meta.get("anio"), int) else None
            )
        entrada = {"archivo": rel}
        if generado:
            entrada["generado"] = generado
        if descargado:
            entrada["descargado"] = descargado
        if periodo_txt:
            entrada["periodo"] = periodo_txt
        artefactos.append(entrada)
    return artefactos


def construir_catalogo() -> dict:
    manifiestos = _escanear_manifiestos()
    artefactos = _escanear_artefactos()

    m_arclim = manifiestos.get("arclim")
    m_dga = manifiestos.get("dga")
    m_energia = manifiestos.get("energia")
    m_lics = manifiestos.get("licitaciones")
    m_seia = manifiestos.get("seia")
    m_sma = manifiestos.get("sma")

    caudales_json = _leer_json(VIZ_PUBLIC_DATOS / "caudales.json") or {}
    caudales_meta = caudales_json.get("meta") if isinstance(caudales_json.get("meta"), dict) else {}
    rios_teselas = (m_dga or {}).get("rios_teselas") if isinstance((m_dga or {}).get("rios_teselas"), dict) else {}

    f_sinca = _fecha_readme(DATA / "aire" / "README.md") or _fecha_csv_columna(
        DATA / "aire" / "viento_rosa_2023.csv", "fecha_descarga"
    )
    f_censo = _fecha_readme(DATA / "censo" / "README.md")
    f_vitales = _fecha_readme(DATA / "vitales" / "README.md")
    f_minvu = _fecha_readme(DATA / "vivienda" / "README.md")
    f_cead = _fecha_readme(DATA / "seguridad" / "README.md")
    f_ppda = _fecha_readme(DATA / "politicas" / "README.md")
    f_arclim = _fecha_manifiesto(m_arclim)
    f_dga_dec = _fecha_manifiesto(m_dga, solo_patron="decretos") or _fecha_readme(DATA / "dga" / "README.md")
    f_dga_cau = (
        _fecha_iso_valida(caudales_meta.get("descarga"))
        or _fecha_manifiesto(m_dga, solo_patron="cr2")
        or _fecha_readme(DATA / "dga" / "README.md")
    )
    f_osm_rios = _fecha_iso_valida(rios_teselas.get("descargado"))
    _osm_snap = re.search(r"/planet/(\d{4})(\d{2})(\d{2})(?:_|/|$)", str(rios_teselas.get("url") or ""))
    p_osm_rios = (
        _fecha_iso_valida(f"{_osm_snap.group(1)}-{_osm_snap.group(2)}-{_osm_snap.group(3)}")
        if _osm_snap
        else None
    ) or f_osm_rios or "Snapshot teselas"
    f_lics = _fecha_manifiesto(m_lics)
    f_seia = _fecha_manifiesto(m_seia)
    f_energia = _fecha_manifiesto(m_energia)
    f_sma = _fecha_manifiesto(m_sma)

    p_sinca = _rango_anios_csv(DATA / "aire" / "pm25_anual.csv", "anio") or "2017–2024"
    p_retc = _rango_anios_csv(DATA / "emisiones" / "pm25_por_comuna_fuente.csv", "anio") or "2017–2024"
    p_vitales = _rango_anios_csv(DATA / "vitales" / "nacimientos_defunciones.csv", "anio") or "2012–2023"
    p_minvu = _rango_anios_csv(DATA / "vivienda" / "permisos_vivienda.csv", "anio") or "2002–2024"
    p_cead = _rango_anios_csv(DATA / "seguridad" / "delitos_comuna_anio.csv", "anio") or "2017–2024"
    p_dga_dec = _rango_anios_csv(DATA / "dga" / "decretos_escasez_rm.csv", "anio") or "2008–2023"
    p_dga_cau = _rango_anios_csv(DATA / "dga" / "caudales_rm_mensual.csv", "anio") or "1980–2017"
    p_lics = _rango_anios_csv(DATA / "licitaciones" / "resumen_comuna_anio.csv", "anio") or "2024"
    p_seia = _rango_anios_csv(DATA / "seia" / "proyectos_rm.csv", "fecha_presentacion") or "1993–2026"
    p_sma = _rango_anios_csv(DATA / "sma" / "procesos_rm.csv", "FechaInicio") or "2013–2026"
    p_proy_ine = _rango_anios_csv(DATA / "censo" / "proyeccion_ine.csv", "anio") or "2017–2035"
    p_energia = f"{f_energia} (foto)" if f_energia else "Foto actual"

    fuentes = [
        {
            "id": "sinca",
            "nombre": "PM2,5 y viento (SINCA / MACAM)",
            "proveedor": "Ministerio del Medio Ambiente",
            "url": "https://sinca.mma.gob.cl/index.php/region/index/id/M",
            "licencia": "Datos públicos MMA (sin licencia explícita)",
            "periodo": p_sinca,
            "descargado": f_sinca,
            "modo": "auto",
            "comando": ".venv/bin/python -I datos/aire/fetch_sinca.py && .venv/bin/python -m datos.aire.fetch_viento",
            "usa_en_ui": True,
            "notas": "Endpoint no documentado del botón de descarga de SINCA; caché local en data/raw/sinca/. La rosa de viento es de 2023.",
        },
        {
            "id": "retc",
            "nombre": "Emisiones de MP2,5 por comuna y fuente (RETC)",
            "proveedor": "Ministerio del Medio Ambiente",
            "url": "https://datosretc.mma.gob.cl",
            "licencia": "Datos abiertos MMA (CKAN)",
            "periodo": p_retc,
            "descargado": None,
            "modo": "auto",
            "comando": ".venv/bin/python datos/emisiones/build_emisiones.py",
            "usa_en_ui": True,
            "notas": "Sin manifest.json aún; descarga desde datasets CKAN con UUIDs fijos (difusas, transporte en ruta y puntuales). Puede devolver 503 o truncar. La vista de leña usa 2023.",
        },
        {
            "id": "ine-censo",
            "nombre": "Censos 2017 y 2024 (población, viviendas y migración)",
            "proveedor": "Instituto Nacional de Estadísticas (INE)",
            "url": "https://censo2024.ine.gob.cl",
            "licencia": "CC BY-SA 4.0",
            "periodo": f"2017 y 2024 (proy. INE {p_proy_ine})",
            "descargado": f_censo,
            "modo": "manual",
            "comando": ".venv/bin/python -m datos.censo.fetch_censo",
            "usa_en_ui": True,
            "notas": "Valida SHA-256 fijos en datos/censo/fetch_censo.py (requiere bsdtar). Si el INE republica tablas o microdatos/parquet de 2024, hay que verificar totales y actualizar hashes.",
        },
        {
            "id": "ine-vitales",
            "nombre": "Estadísticas Vitales (nacimientos y defunciones)",
            "proveedor": "Instituto Nacional de Estadísticas (INE)",
            "url": "https://www.ine.gob.cl/estadisticas/sociales/demografia-y-vitales/nacimientos-matrimonios-y-defunciones",
            "licencia": "CC BY-SA 4.0",
            "periodo": p_vitales,
            "descargado": f_vitales,
            "modo": "auto",
            "comando": ".venv/bin/python -m datos.vitales.fetch_vitales",
            "usa_en_ui": True,
            "notas": "Anuarios de Estadísticas Vitales (cuadro 1.2.2-04). Sin manifest.json propio; fecha tomada de data/vitales/README.md.",
        },
        {
            "id": "minvu",
            "nombre": "Permisos de edificación de vivienda",
            "proveedor": "MINVU (Centro de Estudios de Ciudad y Territorio)",
            "url": "https://catalogo.minvu.cl/cgi-bin/koha/opac-retrieve-file.pl?id=d40a41546b26b2a7fe5f1440af6e6ff2",
            "licencia": "Sin licencia explícita (se cita la fuente)",
            "periodo": p_minvu,
            "descargado": f_minvu,
            "modo": "auto",
            "comando": ".venv/bin/python -m datos.vivienda.fetch_permisos",
            "usa_en_ui": True,
            "notas": "Solo años definitivos (hasta 2024). Un permiso no garantiza vivienda construida. Sin manifest.json propio.",
        },
        {
            "id": "cead",
            "nombre": "Delitos de mayor connotación social (DMCS)",
            "proveedor": "CEAD, Subsecretaría de Prevención del Delito",
            "url": "https://cead.minsegpublica.gob.cl/estadisticas-delictuales/",
            "licencia": "Datos públicos CEAD",
            "periodo": p_cead,
            "descargado": f_cead,
            "modo": "auto",
            "comando": ".venv/bin/python -m datos.seguridad.build_seguridad",
            "usa_en_ui": True,
            "notas": "Casos policiales (denuncias + detenciones). Endpoint POST no documentado del portal. Sin manifest.json propio.",
        },
        {
            "id": "ecos-ppda",
            "nombre": "Revisión de medidas del PPDA RM (D.S. 31/2016)",
            "proveedor": "ECOS-Chile / SEREMI del Medio Ambiente RM",
            "url": "https://airerm.mma.gob.cl/wp-content/uploads/2024/03/2023_Informe-Revision-PPDA.pdf",
            "licencia": "Documento público MMA",
            "periodo": "Corte 2023-11-24",
            "descargado": f_ppda,
            "modo": "fijo",
            "comando": ".venv/bin/python -m datos.politicas.build_credibilidad",
            "usa_en_ui": True,
            "notas": "Informe PDF único (no trae tabla medida por medida, solo conteos por capítulo). Requiere conservar data/raw/politicas/2023_Informe-Revision-PPDA.pdf.",
        },
        {
            "id": "arclim",
            "nombre": "Series climáticas GCM y componentes de riesgo (ARClim)",
            "proveedor": "Ministerio del Medio Ambiente (ARClim)",
            "url": "https://arclim.mma.gob.cl",
            "licencia": "Datos abiertos MMA (API ARClim)",
            "periodo": "1970–2069 (componentes 2035–2065)",
            "descargado": f_arclim,
            "modo": "auto",
            "comando": ".venv/bin/python -m datos.arclim.fetch_arclim",
            "usa_en_ui": True,
            "notas": "1.041 respuestas JSON cacheadas en data/raw/arclim/; spi tiene celdas vacías de origen. Salidas de modelos climáticos con sesgo.",
        },
        {
            "id": "dga-decretos",
            "nombre": "Decretos de escasez hídrica",
            "proveedor": "Dirección General de Aguas (MOP)",
            "url": "https://dga.mop.gob.cl/derechos-de-agua/proteccion-de-las-fuentes/decretos-de-escasez-2/",
            "licencia": "Información pública MOP",
            "periodo": p_dga_dec,
            "descargado": f_dga_dec,
            "modo": "auto",
            "comando": ".venv/bin/python -m datos.dga.fetch_decretos",
            "usa_en_ui": True,
            "notas": "Lee dinámicamente el enlace al XLS histórico. Desde el arreglo de merge=True no borra las entradas de caudales_rm ni rios_teselas en data/dga/manifest.json.",
        },
        {
            "id": "dga-caudales",
            "nombre": "Caudales medios mensuales de ríos",
            "proveedor": "DGA (MOP), compilación (CR)2",
            "url": caudales_meta.get("url") or "https://www.cr2.cl/datos-de-caudales/",
            "licencia": caudales_meta.get("licencia") or "CC0",
            "periodo": p_dga_cau,
            "descargado": f_dga_cau,
            "modo": "fijo",
            "comando": ".venv/bin/python -m datos.dga.fetch_caudales",
            "usa_en_ui": True,
            "notas": "Snapshot (CR)2 versión 2018 (feb-1913 a feb-2018, sin actualizaciones posteriores). Requiere User-Agent de navegador; Overpass suele dar timeout.",
        },
        {
            "id": "osm-rios",
            "nombre": "Trazado de ríos y esteros de la RM",
            "proveedor": "OpenFreeMap / OpenStreetMap",
            "url": "https://openfreemap.org",
            "licencia": "ODbL, © OpenStreetMap contributors",
            "periodo": p_osm_rios,
            "descargado": f_osm_rios,
            "modo": "auto",
            "comando": ".venv/bin/python -m datos.dga.rios_teselas",
            "usa_en_ui": True,
            "notas": "Decodifica teselas vectoriales MVT de OpenFreeMap (respaldo cuando Overpass falla). Actualiza caudales.json y viz/public/geo/rios_rm.geojson.",
        },
        {
            "id": "chilecompra",
            "nombre": "Licitaciones públicas municipales (Mercado Público)",
            "proveedor": "ChileCompra Datos Abiertos",
            "url": "https://datos-abiertos.chilecompra.cl",
            "licencia": "Datos Abiertos ChileCompra",
            "periodo": p_lics,
            "descargado": f_lics,
            "modo": "auto",
            "comando": "make licitaciones LIC_DESDE=2024-01 LIC_HASTA=2024-12",
            "usa_en_ui": True,
            "notas": "ZIP mensuales en Azure Blob (~270 MB por año, versionados con Git LFS en data/raw/licitaciones/).",
        },
        {
            "id": "seia",
            "nombre": "Proyectos en evaluación ambiental (SEIA)",
            "proveedor": "Servicio de Evaluación Ambiental (SEA)",
            "url": "https://seia.sea.gob.cl",
            "licencia": "Información pública SEA",
            "periodo": p_seia,
            "descargado": f_seia,
            "modo": "auto",
            "comando": ".venv/bin/python -m datos.seia.fetch_seia",
            "usa_en_ui": True,
            "notas": "Endpoint JSON del buscador (región 13); pide 100 filas cada 10 s y puede mostrar desafío anti-bot ante ráfagas. Montos sin depurar.",
        },
        {
            "id": "coordinador",
            "nombre": "Centrales y subestaciones eléctricas (Infotécnica)",
            "proveedor": "Coordinador Eléctrico Nacional",
            "url": "https://infotecnica.coordinador.cl",
            "licencia": "API pública Infotécnica",
            "periodo": p_energia,
            "descargado": f_energia,
            "modo": "auto",
            "comando": ".venv/bin/python -m datos.energia.fetch_coordinador",
            "usa_en_ui": True,
            "notas": "Foto instantánea de activos en operación (sin historia ni proyectos en construcción). API pública no documentada.",
        },
        {
            "id": "subdere-dpa",
            "nombre": "División Político Administrativa (límites comunales)",
            "proveedor": "SUBDERE / SNIT",
            "url": "https://ide.subdere.gov.cl/descargas/SHP/Limite_DPA_03082023.rar",
            "licencia": "IDE Chile / SUBDERE",
            "periodo": "2023",
            "descargado": None,
            "modo": "manual",
            "comando": "python3 -I datos/geo/build_comunas.py --shp <carpeta>/DPA_2023/COMUNAS/COMUNAS_v1.shp --out viz/public/geo/comunas_rm.geojson",
            "usa_en_ui": True,
            "notas": "Requiere descargar y extraer manualmente el archivo RAR Limite_DPA_03082023.rar. Genera la geometría de las 52 comunas.",
        },
        {
            "id": "sma",
            "nombre": "Procesos sancionatorios ambientales (SNIFA)",
            "proveedor": "Superintendencia del Medio Ambiente (SMA)",
            "url": "https://snifa.sma.gob.cl/DatosAbiertos",
            "licencia": "Datos abiertos SNIFA",
            "periodo": p_sma,
            "descargado": f_sma,
            "modo": "auto",
            "comando": ".venv/bin/python -m datos.sma.fetch_sancionatorios",
            "usa_en_ui": False,
            "notas": "Descargado en data/sma/procesos_rm.csv, pero actualmente no se muestra en la UI ni entra al modelo. El CSV se aloja en Google Drive con ID fijo que puede rotar.",
        },
    ]

    fechas_activas = [
        f["descargado"]
        for f in fuentes
        if f["usa_en_ui"] and _fecha_iso_valida(f["descargado"]) is not None
    ]
    actualizacion_datos = max(fechas_activas) if fechas_activas else None

    return {
        "generado": date.today().isoformat(),
        "actualizacion_datos": actualizacion_datos,
        "comandos": {
            "offline": "make viz-data",
            "online": "make data-fetch",
            "completo": "make refresh",
        },
        "artefactos": artefactos,
        "fuentes": fuentes,
    }


def main() -> int:
    catalogo = construir_catalogo()
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(catalogo, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    activas = sum(1 for f in catalogo["fuentes"] if f["usa_en_ui"])
    inactivas = len(catalogo["fuentes"]) - activas
    print(
        f"Escrito {OUT.relative_to(ROOT)}: {len(catalogo['fuentes'])} fuentes "
        f"({activas} activas en UI, {inactivas} solo en repo), "
        f"última descarga: {catalogo['actualizacion_datos'] or 'sin fecha'}"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
