/**
 * Paso de la landing al simulador con datos reales (la interfaz de viz/).
 * En el sitio publicado vive en simulador/, junto a la landing (lo copia scripts/incluir-simulador.mjs);
 * en desarrollo, VITE_SIMULADOR_URL apunta al servidor de viz/ (ver .env.development).
 */
export const URL_SIMULADOR: string = (import.meta.env.VITE_SIMULADOR_URL as string | undefined) || "simulador/";

let saliendo = false;

/**
 * Navega de inmediato al simulador real.
 */
export function entrarAlSimulador(): void {
  if (saliendo) return;
  saliendo = true;
  location.assign(URL_SIMULADOR);
}

// La intro siempre parte desde el logo, así que una página restaurada tal como quedó se vuelve a cargar.
window.addEventListener("pageshow", (e) => {
  if (e.persisted) {
    location.reload();
    return;
  }
  saliendo = false;
});
