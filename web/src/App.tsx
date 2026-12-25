import { useCallback, useEffect, useRef, useState } from "react";
import { Logo } from "./Logo";
import { ScrollHint } from "./ScrollHint";
import { SiteHeader } from "./SiteHeader";
import { startIntro } from "./intro";
import type { IntroHandle } from "./intro";
import { Simulator } from "./simulator/Simulator";
import type { SimulatorApi } from "./simulator/engine";

type Sim = { api: SimulatorApi; root: HTMLElement };

const INTRO_VISTA_KEY = "root:intro-vista";

const debeMostrarIntro = () => {
  const params = new URLSearchParams(window.location.search);
  if (params.has("intro")) return true;
  if (params.has("directo")) return false;
  try {
    return localStorage.getItem(INTRO_VISTA_KEY) !== "1";
  } catch {
    return false;
  }
};

const marcarIntroVista = () => {
  try {
    localStorage.setItem(INTRO_VISTA_KEY, "1");
  } catch {
    // Almacenamiento bloqueado (modo privado / políticas estrictas): ignorar sin error.
  }
};

export function App() {
  const [mostrarIntro] = useState(debeMostrarIntro);
  const spacerRef = useRef<HTMLDivElement>(null);
  const layerRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const rootsRef = useRef<HTMLCanvasElement>(null);
  const introRef = useRef<IntroHandle | null>(null);
  const [sim, setSim] = useState<Sim | null>(null);

  const onReady = useCallback((api: SimulatorApi, root: HTMLElement) => setSim({ api, root }), []);
  const onHome = useCallback(() => {
    if (mostrarIntro) introRef.current?.reopen();
    else scrollTo(0, 0);
  }, [mostrarIntro]);

  useEffect(() => {
    if (!mostrarIntro) {
      document.documentElement.classList.remove("intro-on");
      document.body.classList.add("sim-on");
      document.body.style.background = "";
      if (sim) {
        sim.root.classList.remove("is-intro");
        sim.root.classList.add("globe-in");
        sim.root.style.removeProperty("--ui");
        sim.api.setIntro(null);
      }
      return;
    }
    marcarIntroVista();
    const intro = startIntro({ spacer: spacerRef.current!, layer: layerRef.current!, box: boxRef.current!, roots: rootsRef.current!, sim });
    introRef.current = intro;
    return intro.dispose;
  }, [mostrarIntro, sim]);

  return (
    <>
      {mostrarIntro && (
        <>
          <div className="intro-spacer" ref={spacerRef} />
          <div className="logo-layer" ref={layerRef}>
            <canvas className="intro-roots" ref={rootsRef} aria-hidden="true" />
            <Logo ref={boxRef} />
          </div>
        </>
      )}
      <Simulator onReady={onReady} onHome={onHome} skipIntro={!mostrarIntro} />
      {mostrarIntro && <ScrollHint />}
      <SiteHeader />
    </>
  );
}
