// Simulador de comunas: globo d3 en canvas para la landing (mundo 1:110m y comunas RM).
// Optimizado para la landing (donde .panel, .zoom y .legend están ocultos):
//  - no descarga data/detail.js (~2,3 MB) ni decodifica calles OSM,
//  - no lanza simulation.worker.js ni calcula el ranking oculto,
//  - cachea el globo base en un canvas offscreen (solo se redibuja al cambiar
//    tamaño, rotación, proyección, mezcla de intro o tema),
//  - el marcador de Santiago es estático (0 fps en reposo en vez de loop 60 fps),
//  - vuelos de cámara rápidos (<= 250 ms).
import * as d3 from "d3";
import * as topojson from "topojson-client";
import W110 from "./data/w110.json";
import RM from "./data/rm.json";
import { COMUNAS } from "./model.js";

// Communes the real simulator (viz/) ranks. The globe label shows this, not the 12 of the sample
// model below, so the landing and the simulator never disagree on the count.
const COMUNAS_SIMULADOR = 52;

const mounted = new WeakMap();

export function mountSimulator(root, opts={}){
if(mounted.has(root)) return mounted.get(root);
let intro=null;
// startHidden: no dibujar nada hasta el primer setIntro(). Sin esto, al cargar
// se alcanza a pintar un cuadro con el globo grande de la vista "Mundo".
let hidden=!!opts.startHidden;
const TINT_KEYS=["ocean","land","border","grat","accent"];
function tinted(mix){
  const out={...C};
  for(const key of TINT_KEYS) if(intro.tint[key]) out[key]=d3.interpolateRgb(intro.tint[key],C[key])(mix);
  return out;
}
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
const SANTIAGO = [-70.66, -33.47];

/* ---------- geografía (solo mundo 1:110m y comunas RM) ---------- */
function prep(topo){return {land:topojson.merge(topo,topo.objects.countries.geometries), borders:topojson.mesh(topo,topo.objects.countries,(a,b)=>a!==b), chile:topojson.feature(topo,topo.objects.countries).features.find(f=>f.properties.name==="Chile")}}
const G110=prep(W110);
const RMF=topojson.feature(RM,RM.objects.rm).features;
RMF.forEach(f=>{ if(d3.geoArea(f)>6){ const rev=p=>p.forEach(r=>r.reverse()); f.geometry.type==="Polygon"?rev(f.geometry.coordinates):f.geometry.coordinates.forEach(rev);} f.idx=COMUNAS.findIndex(c=>c.name===f.properties.Comuna); f.c=d3.geoCentroid(f); });
const MODELED=RMF.filter(f=>f.idx>=0);
const RM_MESH=topojson.mesh(RM,RM.objects.rm);
const graticule=d3.geoGraticule10();
const span=obj=>{const b=d3.geoBounds(obj); return Math.max((b[1][0]-b[0][0])*Math.cos(b[0][1]*Math.PI/180),(b[1][1]-b[0][1]))*Math.PI/180};
const REGION_FC={type:"FeatureCollection",features:MODELED}, REGION_SPAN=span(REGION_FC);

/* ---------- mapa + caché offscreen del globo base ---------- */
const stage=document.getElementById("stage"), canvas=document.getElementById("map"), ctx=canvas.getContext("2d");
const baseCanvas=document.createElement("canvas"), baseCtx=baseCanvas.getContext("2d");
const projection=d3.geoOrthographic().clipAngle(90).precision(.4), basePath=d3.geoPath(projection,baseCtx);
let Wd=0,Hd=0,cw=0,ch=0,dpr=1,R0=100, view={lon:-58,lat:-22,k:1}, C={}, themeVer=0, anim=null, drawQueued=false;
let baseKey="";
const smooth=(a,b,x)=>{const t=Math.max(0,Math.min(1,(x-a)/(b-a)));return t*t*(3-2*t)};
const wide=()=>innerWidth>860;
function panelW(){return wide()?432:0}
function centerX(k){const world=wide()?Wd*.62:Wd*.5, region=(Wd-panelW())/2; return world+(region-world)*smooth(Math.log(1.4),Math.log(20),Math.log(k))}
function centerY(k){const world=wide()?Hd*.5:Hd*.27; return world+(Hd*.5-world)*smooth(Math.log(1.4),Math.log(20),Math.log(k))}
function fitK(spanRad,frac){return Math.min(Wd-panelW(),Hd)*frac/(R0*spanRad)}
const regionK=()=>fitK(REGION_SPAN,.86);
function applyProj(){
  if(intro) projection.scale(intro.r).translate([intro.x,intro.y]).rotate([-view.lon,-view.lat]);
  else projection.scale(R0*view.k).translate([centerX(view.k),centerY(view.k)]).rotate([-view.lon,-view.lat]);
}
function readTheme(){
  const cs=getComputedStyle(document.documentElement), g=n=>cs.getPropertyValue(n).trim();
  C={page:g("--page"),ocean:g("--ocean"),land:g("--land"),border:g("--border"),grat:g("--grat"),ink:g("--ink"),muted:g("--muted"),accent:g("--accent"),ctx:g("--ctx"),panel:g("--panel"),font:g("--body")};
  themeVer++;
  baseKey="";
}
function resize(){
  const r=stage.getBoundingClientRect();
  dpr=Math.min(devicePixelRatio||1,2);
  Wd=r.width; Hd=r.height;
  cw=Math.round(Wd*dpr); ch=Math.round(Hd*dpr);
  canvas.width=cw; canvas.height=ch; ctx.setTransform(dpr,0,0,dpr,0,0);
  baseCanvas.width=cw; baseCanvas.height=ch; baseCtx.setTransform(dpr,0,0,dpr,0,0);
  baseKey="";
  R0=Math.min(Wd,Hd)*(wide()?.4:.36);
  draw();
}
function level(){const k=view.k; return k<2.2?"world":k<regionK()*.45?"country":"region"}
function requestDraw(){ if(!drawQueued){drawQueued=true; requestAnimationFrame(()=>{drawQueued=false; draw();});} }

function renderBase(pal){
  const k=view.k, lv=level();
  if(root.dataset.level!==lv) root.dataset.level=lv;
  baseCtx.clearRect(0,0,Wd,Hd);
  baseCtx.beginPath(); basePath({type:"Sphere"}); baseCtx.fillStyle=pal.ocean; baseCtx.fill();
  const ga=1-smooth(4,14,k);
  if(ga>0){baseCtx.globalAlpha=ga; baseCtx.beginPath(); basePath(graticule); baseCtx.strokeStyle=pal.grat; baseCtx.lineWidth=.7; baseCtx.stroke(); baseCtx.globalAlpha=1;}
  baseCtx.beginPath(); basePath(G110.land); baseCtx.fillStyle=pal.land; baseCtx.fill(); baseCtx.strokeStyle=pal.border; baseCtx.lineWidth=.8; baseCtx.stroke();
  baseCtx.beginPath(); basePath(G110.borders); baseCtx.lineWidth=.6; baseCtx.stroke();
  const ca=1-smooth(regionK()*.2,regionK()*.5,k);
  if(ca>0&&G110.chile){baseCtx.globalAlpha=ca; baseCtx.beginPath(); basePath(G110.chile); baseCtx.strokeStyle=pal.accent; baseCtx.lineWidth=1.6; baseCtx.stroke(); baseCtx.globalAlpha=1;}
  baseCtx.beginPath(); basePath({type:"Sphere"}); baseCtx.strokeStyle=pal.border; baseCtx.lineWidth=1; baseCtx.stroke();

  const ra=smooth(regionK()*.12,regionK()*.4,k);
  if(ra>0){
    baseCtx.globalAlpha=ra;
    for(const f of RMF){baseCtx.beginPath(); basePath(f); baseCtx.fillStyle=pal.ctx; baseCtx.fill();}
    baseCtx.beginPath(); basePath(RM_MESH); baseCtx.strokeStyle=pal.page; baseCtx.lineWidth=1.2; baseCtx.stroke();
    if(k>regionK()*.55){
      baseCtx.font="700 13px "+pal.font; baseCtx.textAlign="center"; baseCtx.textBaseline="middle"; baseCtx.lineJoin="round";
      const placed=[];
      for(const f of MODELED){
        const p=projection(f.c); if(!p) continue;
        const name=COMUNAS[f.idx].name, tw=baseCtx.measureText(name).width;
        const box=[p[0]-tw/2-4,p[1]-9,p[0]+tw/2+4,p[1]+9];
        if(placed.some(q=>box[0]<q[2]&&box[2]>q[0]&&box[1]<q[3]&&box[3]>q[1])) continue;
        placed.push(box);
        baseCtx.strokeStyle=pal.land; baseCtx.lineWidth=3.5; baseCtx.globalAlpha=ra*.85; baseCtx.strokeText(name,p[0],p[1]);
        baseCtx.globalAlpha=ra; baseCtx.fillStyle=pal.ink; baseCtx.fillText(name,p[0],p[1]);
      }
    }
    baseCtx.globalAlpha=1;
  }
}

function draw(){
  if(!Wd||!Hd) return;
  if(hidden){ ctx.clearRect(0,0,Wd,Hd); return; }
  const mix=intro?intro.mix:1;
  const prec=Math.max(2,Math.ceil(Math.log10(Math.max(1,view.k)))+2);
  const tintKey=intro&&intro.tint?TINT_KEYS.map(k=>intro.tint[k]||"").join(","):"";
  const key=intro
    ? `${Wd}|${Hd}|${dpr}|${themeVer}|i|${intro.x.toFixed(1)}|${intro.y.toFixed(1)}|${intro.r.toFixed(1)}|${mix.toFixed(3)}|${tintKey}|${view.lon.toFixed(prec)}|${view.lat.toFixed(prec)}`
    : `${Wd}|${Hd}|${dpr}|${themeVer}|v|${view.lon.toFixed(prec)}|${view.lat.toFixed(prec)}|${view.k.toFixed(3)}`;
  const pal=intro&&intro.mix<1?tinted(intro.mix):C;
  applyProj();
  if(key!==baseKey){
    renderBase(pal);
    baseKey=key;
  }
  ctx.clearRect(0,0,Wd,Hd);
  if(!Wd||!Hd||!cw||!ch) return;
  ctx.drawImage(baseCanvas,0,0,cw/dpr,ch/dpr);

  // Marcador estático de Santiago (sin loop requestAnimationFrame en reposo).
  const ma=(1-smooth(regionK()*.1,regionK()*.3,view.k))*(intro?intro.ui:1);
  if(ma>0&&d3.geoDistance(SANTIAGO,[view.lon,view.lat])<1.45){
    const p=projection(SANTIAGO);
    if(p){
      ctx.globalAlpha=ma*.35; ctx.beginPath(); ctx.arc(p[0],p[1],11,0,Math.PI*2); ctx.strokeStyle=pal.accent; ctx.lineWidth=1.5; ctx.stroke();
      ctx.globalAlpha=ma; ctx.beginPath(); ctx.arc(p[0],p[1],5.5,0,Math.PI*2); ctx.fillStyle=pal.accent; ctx.fill(); ctx.strokeStyle=pal.land; ctx.lineWidth=2; ctx.stroke();
      const lx=p[0]+34, ly=p[1]-30;
      ctx.beginPath(); ctx.moveTo(p[0]+5,p[1]-5); ctx.lineTo(lx-6,ly+4); ctx.strokeStyle=pal.ink; ctx.lineWidth=1; ctx.stroke();
      ctx.textAlign="left"; ctx.textBaseline="alphabetic"; ctx.font="600 13.5px "+pal.font; ctx.fillStyle=pal.ink; ctx.fillText("Santiago de Chile",lx,ly);
      ctx.font="12.5px "+pal.font; ctx.fillStyle=pal.muted; ctx.fillText(COMUNAS_SIMULADOR+" comunas simuladas",lx,ly+16);
      ctx.globalAlpha=1;
    }
  }
}

function flyTo(lon,lat,k,ms,done){
  if(anim) cancelAnimationFrame(anim.raf);
  const from={...view}; let dl=lon-from.lon; dl=((((dl+540)%360)+360)%360)-180;
  const lk0=Math.log(from.k), lk1=Math.log(k), start=performance.now(), dur=reduced?0:Math.min(ms,250);
  anim={raf:0};
  (function step(now){
    const t=dur?Math.max(0,Math.min(1,(now-start)/dur)):1, e=d3.easeCubicInOut(t), em=d3.easeCubicOut(t);
    const zoomingIn=lk1>lk0;
    view.lon=from.lon+dl*(zoomingIn?em:e); view.lat=from.lat+(lat-from.lat)*(zoomingIn?em:e); view.k=Math.exp(lk0+(lk1-lk0)*(zoomingIn?d3.easeCubicIn(t)*.35+e*.65:e));
    draw();
    if(t<1) anim.raf=requestAnimationFrame(step); else {anim=null; if(done) done();}
  })(start);
}

/* interacción con el mapa (girar globo; clic fuera de región deshabilitado) */
const ptrs=new Map(); let pinch0=null;
function zoomAt(x,y,factor){
  const kMax=regionK()*70, nk=Math.max(1,Math.min(kMax,view.k*factor)); if(nk===view.k) return;
  applyProj(); const a=projection.invert([x,y]); view.k=nk; applyProj(); const b=projection.invert([x,y]);
  if(a&&b&&isFinite(a[0])&&isFinite(b[0])){view.lon+=a[0]-b[0]; view.lat=Math.max(-85,Math.min(85,view.lat+a[1]-b[1]));}
  requestDraw();
}
function stop(){ if(anim){cancelAnimationFrame(anim.raf); anim=null;} }
function pos(e){const r=canvas.getBoundingClientRect(); return [e.clientX-r.left,e.clientY-r.top]}
canvas.addEventListener("pointerdown",e=>{stop(); canvas.setPointerCapture(e.pointerId); ptrs.set(e.pointerId,pos(e)); pinch0=null; canvas.classList.add("dragging");});
canvas.addEventListener("pointermove",e=>{
  const p=pos(e);
  if(!ptrs.has(e.pointerId)) return;
  const prev=ptrs.get(e.pointerId); ptrs.set(e.pointerId,p);
  if(ptrs.size===1){
    const dx=p[0]-prev[0], dy=p[1]-prev[1];
    const deg=180/Math.PI/(R0*view.k);
    view.lon-=dx*deg/Math.max(.2,Math.cos(view.lat*Math.PI/180)); view.lat=Math.max(-85,Math.min(85,view.lat+dy*deg)); requestDraw();
  } else if(ptrs.size===2){
    const [a,b]=[...ptrs.values()], d=Math.hypot(a[0]-b[0],a[1]-b[1]);
    if(pinch0) zoomAt((a[0]+b[0])/2,(a[1]+b[1])/2,d/pinch0); pinch0=d;
  }
});
function up(e){
  ptrs.delete(e.pointerId); pinch0=null; if(!ptrs.size) canvas.classList.remove("dragging");
}
canvas.addEventListener("pointerup",up); canvas.addEventListener("pointercancel",up);
canvas.addEventListener("wheel",e=>{e.preventDefault(); stop(); const p=pos(e); zoomAt(p[0],p[1],Math.exp(-e.deltaY*(e.ctrlKey?.01:.0018)));},{passive:false});

/* arranque */
readTheme();
matchMedia("(prefers-color-scheme: dark)").addEventListener("change",()=>{readTheme(); requestDraw();});
new MutationObserver(()=>{readTheme(); requestDraw();}).observe(document.documentElement,{attributes:true,attributeFilter:["data-theme"]});
new ResizeObserver(resize).observe(stage); resize();
if(document.fonts&&document.fonts.ready) document.fonts.ready.then(()=>{baseKey=""; requestDraw();});

const HOME=[-58,-22];
const api={
  setIntro(cam){ intro=cam; hidden=false; draw(); },
  // Vuelve a la vista "Mundo" de partida y avisa al terminar.
  goHome(){
    return new Promise(done=>{
      stop();
      const atHome=view.k<1.02&&Math.abs(view.lon-HOME[0])<.5&&Math.abs(view.lat-HOME[1])<.5;
      flyTo(HOME[0],HOME[1],1,atHome?0:200,done);
    });
  },
  world(){
    const r=stage.getBoundingClientRect(), w=r.width, h=r.height, isWide=innerWidth>860;
    return {x:isWide?w*.62:w*.5, y:isWide?h*.5:h*.27, r:Math.min(w,h)*(isWide?.4:.36)};
  }
};
mounted.set(root,api);
return api;
}

// El motor monta listeners y observers sobre el DOM. En desarrollo,
// si este archivo cambia, recargar la página entera.
if(import.meta.hot) import.meta.hot.accept(()=>location.reload());
