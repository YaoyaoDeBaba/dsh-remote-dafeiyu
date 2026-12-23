import {requireThat, rounded} from './geometry.mjs';

// M5b/test/driver.mjs observation format. Never infer player combat from the enemy HUD flag.
export function trace(r, scale=100) {
  const {track,tracking,events,last,native}=r;
  const fields=['world_ms','xPx','yPx','engaged'];
  requireThat(Array.isArray(track) && track.length>0 && Array.isArray(tracking) &&
    fields.every(k=>tracking.includes(k)) && Array.isArray(events) && Array.isArray(last?.camps) &&
    Array.isArray(native?.picked) && Number.isFinite(scale) && scale>0,'缺 M5b 轨迹、事件、最终营地或原生选敌记录');
  const [T,X,Y,E]=fields.map(k=>tracking.indexOf(k));
  requireThat(track.every(row=>[T,X,Y,E].every(j=>Number.isFinite(row[j]))),'轨迹列不完整');
  const owners=new Map(),ambiguous=new Set();
  for(const e of events) if(e.event==='spawn') for(const [uid] of e.bodies){
    if(owners.has(uid) && owners.get(uid)!==e.id) ambiguous.add(uid);
    owners.set(uid,e.id);
  }
  const orders=events.filter(e=>e.event==='auto-order' && e.order===3);
  const receipts=events.filter(e=>e.event==='receipt');
  const route=[];
  for(const row of track){
    const x=row[X]/scale,z=row[Y]/scale,prev=route.at(-1);
    if(!prev||Math.hypot(prev[0]-x,prev[1]-z)>=.12||row===track.at(-1)) route.push([rounded(x),rounded(z)]);
  }
  const points=last.camps.map(c=>{
    const id=c.id,ev=events.filter(e=>e.id===id),aggro=ev.filter(e=>e.event==='aggro');
    const arrivals=ev.filter(e=>e.event==='spawn');
    const pk=native.picked.filter(v=>!ambiguous.has(v[4])&&owners.get(v[4])===id);
    const windows=[];
    let window,alive=0;
    for(const e of ev) {
      if(e.event==='aggro'){
        if(window) window[1]=e.t;
        window=[e.t,Infinity];windows.push(window);alive=e.remaining;
      } else if(window && (e.event==='leave'||e.event==='spawn'||(e.event==='death'&&--alive===0))) {
        window[1]=e.t;window=null;
      }
    }
    let engagedSamples=0,min=Infinity,pick=Infinity;
    for(const row of track) {
      min=Math.min(min,Math.hypot(row[X]-c.x,row[Y]-c.y));
      if(row[E] && windows.some(([a,b])=>a<=row[T]&&row[T]<=b)) engagedSamples++;
    }
    for(const row of pk) pick=Math.min(pick,Math.hypot(row[2]-row[5],row[3]-row[6]));
    const clears=receipts.filter(e=>e.id===id&&e.type==='clear');
    return {id,boss:c.boss,rangeM:c.radius/scale,spawned:arrivals.length,
      centreM:rounded(min/scale),entries:aggro.length,picks:pk.length,
      pickedM:pk.length?rounded(pick/scale):null,engagedSamples,
      deaths:ev.filter(e=>e.event==='death').length,clears:clears.length,
      earned:clears.filter(e=>e.earned).length,debits:clears.filter(e=>e.debited).length,remaining:c.left};
  });
  const small=points.filter(v=>!v.boss);
  const summary={samples:track.length,pxPerMeter:scale,autoOrders:orders.length,
    nativeOrders:native.orders?.filter(e=>e.order===3).length??null,
    spawned:small.filter(v=>v.spawned).length,alerted:small.filter(v=>v.entries).length,
    paid:small.filter(v=>v.earned).length,mobsLeft:small.reduce((n,v)=>n+v.remaining,0),
    firstBoss:receipts.filter(e=>e.type==='clear'&&e.kind==='boss'&&e.first&&!e.debited).length,
    chest:receipts.filter(e=>e.type==='open'&&e.earned).length,
    complete:receipts.some(e=>e.complete===true),
    unknownPicks:native.picked.filter(row=>ambiguous.has(row[4])||!owners.has(row[4])).length,
    points};
  return {summary,route};
}
