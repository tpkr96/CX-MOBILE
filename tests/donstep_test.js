// M16 exit parity: the app's donStep on 1-minute bars vs the validated CXVAL.simulate exit rules on 1-hour bars.
// Run: node tests/donstep_test.js   (no packages; reads index.html next to this folder)
const fs=require('fs'),path=require('path');
const html=fs.readFileSync(process.argv[2]||path.join(__dirname,'..','index.html'),'utf8');
const start=html.indexOf('/* CX-MOBILE strategy validation engine'),m={exports:{}};new Function('module','exports',html.slice(start,html.indexOf('</script>',start)))(m,m.exports);const V=m.exports;
const src=html.match(/function donStep\(s,b,hourEnd,tsEnd\)\{[\s\S]*?\n  return null;\}/)[0];
const donStep=new Function(src+';return donStep;')();
const H=3600e3,M=60e3;let fails=0,n=0,trailExits=0,stopExits=0,timeExits=0;
function rnd(seed){let a=seed>>>0;return()=>{a=(a+0x6D2B79F5)>>>0;let t=a;t=Math.imul(t^(t>>>15),t|1);t^=t+Math.imul(t^(t>>>7),t|61);return((t^(t>>>14))>>>0)/4294967296;};}
for(let seed=1;seed<=300;seed++){
  const r=rnd(seed),d=r()<0.5?1:-1,drift=(r()-0.5)*0.0006,vol=0.0008+r()*0.0015;
  const minutes=[];let p=100,t0=Date.UTC(2026,0,1);
  const hours=24*(seed%7===0?35:12); // some paths run past the 30-day limit
  for(let i=0;i<hours*60;i++){const o=p;let h=o,l=o;for(let k=0;k<3;k++){p*=1+drift+vol*(r()-0.5)*2;h=Math.max(h,p);l=Math.min(l,p);}
    if(r()<0.0005)p*=1+(r()-0.5)*0.08; // occasional gap
    minutes.push({t:t0+i*M,o,h:Math.max(h,p),l:Math.min(l,p),c:p});}
  const hourly=[];for(let i=0;i<minutes.length;i+=60){const g=minutes.slice(i,i+60);hourly.push({t:g[0].t,o:g[0].o,h:Math.max(...g.map(x=>x.h)),l:Math.min(...g.map(x=>x.l)),c:g[g.length-1].c,v:1});}
  // a trade entered at the open of hour 0 with stop 2*A and trail 5*A, A = 1% of price
  const entry=hourly[0].o,A=entry*0.01,stop=entry-d*2*A,trail=5*A,maxT=hourly[0].t+30*24*H;
  // --- validated logic, transcribed bar by bar from CXVAL.simulate section (b) with slip=0
  let q={d,stop,stop0:stop,trail,hi:entry,lo:entry},ref=null;
  for(const b of hourly){
    if(d>0&&b.l<=q.stop){ref={px:Math.min(b.o,q.stop),t:b.t,why:q.stop>q.stop0?'trail':'stop'};break;}
    if(d<0&&b.h>=q.stop){ref={px:Math.max(b.o,q.stop),t:b.t,why:q.stop<q.stop0?'trail':'stop'};break;}
    if(b.t+H>=maxT){ref={px:b.c,t:b.t+H,why:'time'};break;}
    q.hi=Math.max(q.hi,b.h);q.lo=Math.min(q.lo,b.l);q.stop=d>0?Math.max(q.stop,q.hi-q.trail):Math.min(q.stop,q.lo+q.trail);}
  // --- the app: donStep on every closed 1-minute bar
  const s={d,entry,stop,peak:entry,hx:entry,trailed:false,trailDist:trail,n:0,maxT};let got=null;
  for(const b of minutes){const end=b.t+M;const x=donStep(s,b,end%H===0,end);if(x){got={px:x.exit,t:b.t,why:x.why==='maxhold'?'time':x.why};break;}}
  if(!ref&&!got)continue;n++;
  const sameHour=ref&&got&&Math.floor(got.t/H)===Math.floor((ref.why==='time'?ref.t-1:ref.t)/H);
  const pxOk=ref&&got&&(ref.why==='time'||Math.abs(got.px-ref.px)/ref.px<1e-12||(got.px!==ref.px&&Math.abs(got.px-ref.px)/ref.px<0.05&&(d>0?got.px<=q.stop+1e-9:got.px>=q.stop-1e-9)));
  const ok=ref&&got&&ref.why===got.why&&sameHour&&pxOk;
  if(ref)({trail:()=>trailExits++,stop:()=>stopExits++,time:()=>timeExits++})[ref.why]();
  if(!ok){fails++;if(fails<=5)console.log('MISMATCH seed',seed,JSON.stringify({ref,got}));}
}
console.log(`paths ${n}: exits trail ${trailExits}, stop ${stopExits}, time ${timeExits} · mismatches ${fails}`);
// sanity: the embedded engine is the validated one
console.log('CXVAL defaults', JSON.stringify((({N,atrN,kStop,kTrail,maxHoldMs,riskPct,maxOpen,maxLev,killPct})=>({N,atrN,kStop,kTrail,maxHoldDays:maxHoldMs/864e5,riskPct,maxOpen,maxLev,killPct}))(V.DEFAULTS)));
process.exit(fails?1:0);
