// Modelo del "Simulador de comunas": datos de ejemplo y Monte Carlo con semilla.
// Lo usan engine.js (los datos) y simulation.worker.js (la simulación, fuera
// del hilo principal para no retrasar el globo del logo).
export const COMUNAS = [
  {name:"Santiago",         pm:24, del:9800, pob:440, growth:0.9, planCred:.45, seia:false, sens:1.0},
  {name:"Providencia",      pm:22, del:7200, pob:145, growth:0.5, planCred:.70, seia:false, sens:0.3},
  {name:"Las Condes",       pm:20, del:3600, pob:300, growth:0.6, planCred:.75, seia:false, sens:0.2},
  {name:"Ñuñoa",            pm:22, del:3900, pob:245, growth:0.8, planCred:.65, seia:false, sens:0.4},
  {name:"Maipú",            pm:25, del:2600, pob:505, growth:0.3, planCred:.50, seia:true,  sens:0.4},
  {name:"Puente Alto",      pm:26, del:2900, pob:570, growth:0.4, planCred:.40, seia:false, sens:0.3},
  {name:"La Florida",       pm:24, del:3200, pob:375, growth:0.2, planCred:.55, seia:false, sens:0.3},
  {name:"Pudahuel",         pm:29, del:3400, pob:230, growth:0.7, planCred:.35, seia:true,  sens:0.3},
  {name:"Cerro Navia",      pm:30, del:3100, pob:130, growth:-0.2,planCred:.25, seia:false, sens:0.2},
  {name:"Quilicura",        pm:27, del:3800, pob:215, growth:1.0, planCred:.40, seia:true,  sens:0.7},
  {name:"Estación Central", pm:26, del:6100, pob:210, growth:1.2, planCred:.30, seia:false, sens:1.0},
  {name:"Peñalolén",        pm:23, del:2700, pob:240, growth:0.3, planCred:.60, seia:false, sens:0.2}
];
export const PPDA_CRED = .60, SEIA_PROB = .70;

/* ---------- Monte Carlo (corre una vez) ---------- */
export function mulberry32(a){return function(){a|=0;a=a+0x6D2B79F5|0;let t=Math.imul(a^a>>>15,1|a);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296}}

function quickselect(arr, k, left, right){
  while(right>left){
    const t=arr[(left+right)>>>1];
    let i=left, j=right;
    while(i<=j){
      while(arr[i]<t) i++;
      while(arr[j]>t) j--;
      if(i<=j){
        const tmp=arr[i]; arr[i]=arr[j]; arr[j]=tmp;
        i++; j--;
      }
    }
    if(j<k) left=i;
    if(k<i) right=j;
  }
  return arr[k];
}

function quantiles(buf, years, n, v0){
  const out=new Array(years+1);
  out[0]={lo:v0, mid:v0, hi:v0};
  if(n<=0){
    for(let y=1;y<=years;y++) out[y]={lo:v0, mid:v0, hi:v0};
    return out;
  }
  if(n===1){
    for(let y=1;y<=years;y++){ const v=buf[y-1]; out[y]={lo:v, mid:v, hi:v}; }
    return out;
  }
  const iLo=Math.min(n-1,Math.floor(.1*n));
  const iMid=Math.min(n-1,Math.floor(.5*n));
  const iHi=Math.min(n-1,Math.floor(.9*n));
  for(let y=1;y<=years;y++){
    const off=(y-1)*n, end=off+n-1;
    const lo=quickselect(buf,off+iLo,off,end);
    const mid=iMid===iLo?lo:quickselect(buf,off+iMid,off+iLo+1,end);
    const hi=iHi===iMid?mid:quickselect(buf,off+iHi,off+iMid+1,end);
    out[y]={lo, mid, hi};
  }
  return out;
}

/**
 * Runs a seeded Monte Carlo simulation for a single commune.
 * @returns {{
 *   q: {
 *     pm: Array<{lo: number, mid: number, hi: number}>,
 *     del: Array<{lo: number, mid: number, hi: number}>,
 *     pob: Array<{lo: number, mid: number, hi: number}>
 *   },
 *   src: null | {
 *     pm: {ppda: Float64Array, seia: Float64Array, pob: Float64Array},
 *     del: {plan: Float64Array},
 *     pob: {tend: Float64Array, seia: Float64Array, shock: Float64Array}
 *   }
 * }}
 */
export function simulate(c, o){
  const years=o.years, n=o.n, y0=o.y0||0, shock=!!o.shock, skipSrc=!!o.skipSrc;
  const invN=1/n, growthBase=c.growth/100, seia=c.seia, sens=c.sens, planCred=c.planCred;
  const pmBuf=new Float64Array(years*n);
  const delBuf=new Float64Array(years*n);
  const pobBuf=new Float64Array(years*n);
  const nat=new Float64Array(years+1);
  for(let y=1;y<=years;y++) nat[y]=NAT(y+y0)+growthBase;

  let pmPpda, pmSeia, pmPob, delPlan, pobTend, pobSeia, pobShock, src=null;
  if(!skipSrc){
    pmPpda=new Float64Array(years+1);
    pmSeia=new Float64Array(years+1);
    pmPob=new Float64Array(years+1);
    delPlan=new Float64Array(years+1);
    pobTend=new Float64Array(years+1);
    pobSeia=new Float64Array(years+1);
    pobShock=new Float64Array(years+1);
    src={
      pm:{ppda:pmPpda, seia:pmSeia, pob:pmPob},
      del:{plan:delPlan},
      pob:{tend:pobTend, seia:pobSeia, shock:pobShock}
    };
  }

  // Hoisted RNG & Marsaglia polar normal generator (reuses spare draw).
  let state=0, hasSpare=false, spare=0;
  function rnd(){
    state=(state+0x6D2B79F5)|0;
    let t=Math.imul(state^(state>>>15),1|state);
    t=(t+Math.imul(t^(t>>>7),61|t))^t;
    return ((t^(t>>>14))>>>0)/4294967296;
  }
  function G(){
    if(hasSpare){ hasSpare=false; return spare; }
    let u, v, s;
    do {
      u=rnd()*2-1;
      v=rnd()*2-1;
      s=u*u+v*v;
    } while(s>=1||s===0);
    const m=Math.sqrt(-2*Math.log(s)/s);
    spare=v*m;
    hasSpare=true;
    return u*m;
  }

  const lSeiaPobConst=Math.log1p(.0015);
  const seedBase=o.seed;
  for(let r=0;r<n;r++){
    state=(seedBase+r*7919)|0;
    hasSpare=false;
    const ppdaOk=rnd()<PPDA_CRED;
    const ppdaRate=(.008+.014*rnd())*(ppdaOk?(.5+.5*rnd()):(.25*rnd()));
    const planOk=rnd()<planCred;
    const planRate=(.006+.019*rnd())*(planOk?(.5+.5*rnd()):(.2*rnd()));
    const built=(rnd()<SEIA_PROB)&&seia;
    const seiaPm=.4+rnd();
    const shockRate=.009*rnd()*sens;
    const beta=.1+.2*rnd();
    const drift=G()*.004;

    const lPpdaEarly=skipSrc?0:Math.log1p(-ppdaRate);
    const lPpdaLate=skipSrc?0:Math.log1p(-ppdaRate*.15);
    const lPlanEarly=skipSrc?0:Math.log1p(-planRate);
    const lPlanLate=skipSrc?0:Math.log1p(-planRate*.2);
    const lSeiaPobOn=skipSrc?0:(built?lSeiaPobConst:0);
    const lShockOn=skipSrc?0:(shock?Math.log1p(shockRate):0);

    let pm=c.pm, del=c.del, pob=c.pob;
    let lPpda=0, lSeiaPm=0, lBridge=0, lPlan=0, lTend=0, lSeiaPob=0, lShock=0;
    for(let y=1;y<=years;y++){
      const g=nat[y]+G()*.003;
      const gS=(built&&y>=3&&y<=12)?.0015:0;
      const gK=(shock&&y<=6)?shockRate:0;
      const gTot=g+gS+gK;
      pob*=1+gTot;

      const fP=y<=12?-ppdaRate:-ppdaRate*.15;
      const fB=beta*gTot;
      pm*=(1+fP)*(1+fB)*(1+G()*.015);
      if(built&&y===3){
        const b=pm;
        pm+=seiaPm;
        if(!skipSrc) lSeiaPm+=Math.log(pm/b);
      }
      if(pm<8) pm=8;

      const fL=y<=8?-planRate:-planRate*.2;
      del*=(1+fL)*(1+drift+G()*.025);

      const idx=(y-1)*n+r;
      pmBuf[idx]=pm; delBuf[idx]=del; pobBuf[idx]=pob;

      if(!skipSrc){
        lTend+=Math.log1p(g);
        if(gS) lSeiaPob+=lSeiaPobOn;
        if(gK) lShock+=lShockOn;
        lPpda+=y<=12?lPpdaEarly:lPpdaLate;
        lBridge+=Math.log1p(fB);
        lPlan+=y<=8?lPlanEarly:lPlanLate;
        pmPpda[y]+=lPpda*invN; pmSeia[y]+=lSeiaPm*invN; pmPob[y]+=lBridge*invN;
        delPlan[y]+=lPlan*invN;
        pobTend[y]+=lTend*invN; pobSeia[y]+=lSeiaPob*invN; pobShock[y]+=lShock*invN;
      }
    }
  }
  const q={
    pm: quantiles(pmBuf, years, n, c.pm),
    del: quantiles(delBuf, years, n, c.del),
    pob: quantiles(pobBuf, years, n, c.pob)
  };
  return {q, src};
}
/* ONU, World Population Prospects 2024: el crecimiento de Chile se frena y pasa a negativo cerca de 2040 */
export function NAT(y){return y<=0?0:Math.max(-.0075,-.0003*y)}
/** Corre todas las réplicas: la usa simulation.worker.js. */
export function runAll(){
  const SIM = COMUNAS.map((c,i)=>({
    off: simulate(c,{years:30,n:500,seed:1000+i*131,shock:false}),
    on:  simulate(c,{years:30,n:500,seed:1000+i*131,shock:true})
  }));
  const VALID = COMUNAS.map((c,i)=>{
    const c17={...c, pm:c.pm*1.13, del:c.del*1.05, pob:c.pob/Math.pow(1+c.growth/100,7)};
    return {
      model: simulate(c17,{years:7,n:300,seed:50+i*17,shock:false,y0:-9,skipSrc:true}).q,
      obs:   simulate(c17,{years:7,n:1,seed:9000+i*29,shock:false,y0:-9,skipSrc:true}).q
    };
  });
  return {SIM, VALID};
}
