"""Pruebas del catálogo unificado de fuentes y preservación de manifiestos."""
from __future__ import annotations

import json
import tempfile
import unittest
from datetime import date
from pathlib import Path

from datos.comun import ROOT, escribir_manifiesto
from datos.viz.build_inversion import _fecha_manifiesto

FUENTES_JSON = ROOT / "viz" / "public" / "datos" / "fuentes.json"
DGA_MANIFEST = ROOT / "data" / "dga" / "manifest.json"

FUENTES_ACTIVAS_ESPERADAS = {
    "sinca",
    "retc",
    "ine-censo",
    "ine-vitales",
    "minvu",
    "cead",
    "ecos-ppda",
    "arclim",
    "dga-decretos",
    "dga-caudales",
    "osm-rios",
    "chilecompra",
    "seia",
    "coordinador",
    "subdere-dpa",
}
CAMPOS_REQUERIDOS = {
    "id",
    "nombre",
    "proveedor",
    "url",
    "licencia",
    "periodo",
    "descargado",
    "modo",
    "comando",
    "usa_en_ui",
    "notas",
}
MODOS_VALIDOS = {"auto", "manual", "fijo"}


def _es_iso(valor: str) -> bool:
    try:
        date.fromisoformat(valor)
        return len(valor) == 10
    except (TypeError, ValueError):
        return False


class TestFuentesCatalogo(unittest.TestCase):
    def setUp(self) -> None:
        self.assertTrue(FUENTES_JSON.exists(), f"Falta {FUENTES_JSON}")
        self.catalogo = json.loads(FUENTES_JSON.read_text(encoding="utf-8"))

    def test_encabezado_y_fechas_iso(self) -> None:
        self.assertTrue(_es_iso(self.catalogo.get("generado")))
        if self.catalogo.get("actualizacion_datos") is not None:
            self.assertTrue(_es_iso(self.catalogo["actualizacion_datos"]))
        self.assertEqual(
            self.catalogo.get("comandos"),
            {
                "offline": "make viz-data",
                "online": "make data-fetch",
                "completo": "make refresh",
            },
        )

    def test_incluye_todas_las_fuentes_activas_y_sma_inactiva(self) -> None:
        fuentes = self.catalogo.get("fuentes")
        self.assertIsInstance(fuentes, list)
        por_id = {f["id"]: f for f in fuentes}
        self.assertEqual(len(por_id), len(fuentes), "Hay ids duplicados en fuentes.json")
        self.assertTrue(
            FUENTES_ACTIVAS_ESPERADAS <= set(por_id),
            f"Faltan fuentes activas: {sorted(FUENTES_ACTIVAS_ESPERADAS - set(por_id))}",
        )
        for fid in FUENTES_ACTIVAS_ESPERADAS:
            self.assertTrue(por_id[fid]["usa_en_ui"], f"{fid} debería tener usa_en_ui=True")
        self.assertIn("sma", por_id)
        self.assertFalse(por_id["sma"]["usa_en_ui"])

    def test_esquema_valido_por_fuente(self) -> None:
        for f in self.catalogo["fuentes"]:
            self.assertTrue(
                CAMPOS_REQUERIDOS <= set(f),
                f"Faltan campos en {f.get('id')}: {sorted(CAMPOS_REQUERIDOS - set(f))}",
            )
            self.assertIn(f["modo"], MODOS_VALIDOS)
            self.assertIsInstance(f["usa_en_ui"], bool)
            if f["descargado"] is not None:
                self.assertTrue(_es_iso(f["descargado"]), f"Fecha inválida en {f['id']}: {f['descargado']}")
            if f["url"] is not None:
                self.assertTrue(f["url"].startswith("https://"), f"URL no HTTPS en {f['id']}: {f['url']}")

    def test_osm_rios_usa_url_navegable(self) -> None:
        por_id = {f["id"]: f for f in self.catalogo["fuentes"]}
        osm_rios = por_id["osm-rios"]
        self.assertEqual(osm_rios["url"], "https://openfreemap.org")
        self.assertEqual(osm_rios["periodo"], "2026-11-15")


class TestManifiestos(unittest.TestCase):
    def test_dga_manifest_conserva_decretos_caudales_y_rios(self) -> None:
        manifest = json.loads(DGA_MANIFEST.read_text(encoding="utf-8"))
        self.assertIn("caudales_rm", manifest)
        self.assertIn("rios_teselas", manifest)
        archivos = manifest.get("archivos", {})
        self.assertTrue(any("decretos" in k.lower() for k in archivos), "Faltan entradas de decretos")
        self.assertTrue(any("cr2" in k.lower() for k in archivos), "Faltan entradas de caudales CR2")

    def test_escribir_manifiesto_merge_preserva_claves_hermanas(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            carpeta = Path(tmp)
            inicial = {
                "fuente": "original",
                "caudales_rm": {"fecha": "2026-11-21"},
                "rios_teselas": {"teselas": 586},
                "archivos": {
                    "data/raw/dga/cr2.zip": {"url": "https://example.org/cr2.zip", "descargado": "2026-11-21", "sha256": "a" * 64}
                },
            }
            (carpeta / "manifest.json").write_text(json.dumps(inicial), encoding="utf-8")

            escribir_manifiesto(
                carpeta,
                "DGA decretos",
                {"data/raw/dga/decretos.xls": {"url": "https://example.org/d.xls", "descargado": "2026-12-25", "sha256": "b" * 64}},
                merge=True,
                filas_rm_descartadas=["N° 54"],
            )
            resultado = json.loads((carpeta / "manifest.json").read_text(encoding="utf-8"))
            self.assertEqual(resultado["fuente"], "DGA decretos")
            self.assertEqual(resultado["caudales_rm"], {"fecha": "2026-11-21"})
            self.assertEqual(resultado["rios_teselas"], {"teselas": 586})
            self.assertEqual(resultado["filas_rm_descartadas"], ["N° 54"])
            self.assertIn("data/raw/dga/cr2.zip", resultado["archivos"])
            self.assertIn("data/raw/dga/decretos.xls", resultado["archivos"])

    def test_escribir_manifiesto_merge_falla_con_json_corrupto_o_no_dict(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            carpeta = Path(tmp)
            manifest = carpeta / "manifest.json"
            manifest.write_text("{corrupto", encoding="utf-8")
            with self.assertRaises(json.JSONDecodeError):
                escribir_manifiesto(carpeta, "fuente", {}, merge=True)

            manifest.write_text(json.dumps(["no", "es", "dict"]), encoding="utf-8")
            with self.assertRaises(ValueError):
                escribir_manifiesto(carpeta, "fuente", {}, merge=True)

    def test_fecha_manifiesto_lee_fecha_o_retorna_none(self) -> None:
        self.assertTrue(_es_iso(_fecha_manifiesto(ROOT / "data" / "energia" / "manifest.json") or ""))
        self.assertTrue(_es_iso(_fecha_manifiesto(ROOT / "data" / "seia" / "manifest.json") or ""))
        self.assertTrue(_es_iso(_fecha_manifiesto(DGA_MANIFEST, solo_patron="decretos") or ""))
        self.assertIsNone(_fecha_manifiesto(ROOT / "data" / "no_existe" / "manifest.json"))

    def test_fecha_manifiesto_patron_sin_coincidencias_retorna_none(self) -> None:
        self.assertIsNone(_fecha_manifiesto(DGA_MANIFEST, solo_patron="patron_inexistente"))

    def test_fecha_manifiesto_rechaza_fechas_no_iso(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            manifest = Path(tmp) / "manifest.json"
            manifest.write_text(
                json.dumps(
                    {
                        "archivos": {
                            "a": {"descargado": "9999-99-99"},
                            "b": {"descargado": "2026/11/21"},
                            "c": {"descargado": "2026-11-21T10:00:00"},
                            "d": {"descargado": "desconocida"},
                        }
                    }
                ),
                encoding="utf-8",
            )
            self.assertIsNone(_fecha_manifiesto(manifest))

            manifest.write_text(
                json.dumps(
                    {
                        "archivos": {
                            "bad": {"descargado": "9999-99-99"},
                            "good": {"descargado": "2026-11-21"},
                        }
                    }
                ),
                encoding="utf-8",
            )
            self.assertEqual(_fecha_manifiesto(manifest), "2026-11-21")


if __name__ == "__main__":
    unittest.main()
