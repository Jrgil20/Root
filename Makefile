PY := .venv/bin/python
LIC_DESDE ?= 2024-01
LIC_HASTA ?= 2024-12

.PHONY: setup test lint experiments licitaciones licitaciones-detalle simulate validate fuentes data-fetch viz-data refresh web web-build clean

setup:            ## create .venv and install dev dependencies
	python3 -m venv .venv
	$(PY) -m pip install -q --upgrade pip
	$(PY) -m pip install -q -e ".[dev]"

test:             ## run the whole validation suite
	$(PY) -m pytest

lint:             ## static checks
	$(PY) -m ruff check .

experiments:      ## replicas for the reference model -> results/*.csv
	$(PY) -m experiments.replicate

licitaciones:     ## download and aggregate ChileCompra procurement data -> data/licitaciones/
	$(PY) -m datos.licitaciones.fetch_licitaciones --desde $(LIC_DESDE) --hasta $(LIC_HASTA)

licitaciones-detalle: ## per-tender contribution to municipal credibility (from simulacion.json) -> viz/datos/licitaciones.json
	$(PY) -m experiments.licitaciones_aporte

simulate:         ## calibrate, validate out of sample -> promises -> climate risk -> viz/datos/simulacion.json
	$(PY) -m experiments.calibrar_aire
	$(PY) -m experiments.calibrar_hogares
	$(PY) -m experiments.calibrar_seguridad
	$(PY) -m experiments.validar_poblacion
	$(PY) -m experiments.validar
	$(PY) -m experiments.promesas
	$(PY) -m experiments.simular

validate:         ## out-of-sample test vs no change and trend, water risk vs DGA decrees -> docs/validacion.md, README table
	$(PY) -m experiments.calibrar_aire
	$(PY) -m experiments.calibrar_hogares
	$(PY) -m experiments.calibrar_seguridad
	$(PY) -m experiments.validar_poblacion
	$(PY) -m experiments.validar

fuentes:          ## rebuild unified source catalog -> viz/public/datos/fuentes.json
	$(PY) -I datos/viz/build_fuentes.py

data-fetch:       ## run repeatable online data fetchers (prints reminder for manual/fixed sources)
	$(PY) -I datos/aire/fetch_sinca.py
	$(PY) -m datos.aire.fetch_viento
	$(PY) datos/emisiones/build_emisiones.py
	$(PY) -m datos.vitales.fetch_vitales
	$(PY) -m datos.vivienda.fetch_permisos
	$(PY) -m datos.seguridad.build_seguridad
	$(PY) -m datos.arclim.fetch_arclim
	$(PY) -m datos.dga.fetch_decretos
	$(PY) -m datos.dga.rios_teselas
	$(PY) -m datos.licitaciones.fetch_licitaciones --desde $(LIC_DESDE) --hasta $(LIC_HASTA)
	$(PY) -m datos.seia.fetch_seia
	$(PY) -m datos.energia.fetch_coordinador
	$(PY) -m datos.sma.fetch_sancionatorios
	@echo ""
	@echo "Recordatorio — fuentes manuales o snapshots fijos (NO se ejecutan automáticamente):"
	@echo "  1. SUBDERE DPA shapefile (RAR manual): ver datos/geo/build_comunas.py"
	@echo "  2. Censo 2017/2024 (SHA-256 fijos / microdatos o parquet 2024): $(PY) -m datos.censo.fetch_censo"
	@echo "  3. DGA/(CR)2 caudales (snapshot 2018): $(PY) -m datos.dga.fetch_caudales"
	@echo "  4. ECOS-Chile revisión PPDA (PDF fijo 2023): $(PY) -m datos.politicas.build_credibilidad"

viz-data: simulate ## rebuild every offline JSON consumed by the UI in exact dependency order
	$(PY) -m experiments.simular --hasta 2040 --salida viz/datos/simulacion-15.json
	$(PY) -m experiments.exportar_demografia
	$(PY) -m experiments.exportar_demografia --hasta 2040 --salida viz/public/datos/demografia-15.json
	$(PY) -m experiments.licitaciones_aporte
	$(PY) -I datos/viz/partir_licitaciones.py
	$(PY) -I datos/viz/build_inversion.py
	$(PY) -I datos/viz/build_lena.py
	$(PY) -I datos/viz/build_fuentes.py

refresh:          ## fetch online sources and rebuild every offline UI JSON
	$(MAKE) data-fetch
	$(MAKE) viz-data

web:              ## run the landing page dev server (http://localhost:5173)
	cd web && npm install && npm run dev

web-build:        ## build the landing page into web/dist
	cd web && npm ci && npm run build

clean:
	rm -rf .pytest_cache .ruff_cache results/*.csv
