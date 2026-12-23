import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {requireThat, paired, inspect, pack, rounded} from './geometry.mjs';
import {trace} from './trace.mjs';

export const digest=b=>createHash('sha256').update(b).digest('hex');
export const readJSON=f=>JSON.parse(fs.readFileSync(f,'utf8').replace(/^\uFEFF/,''));
export const shortHash=h=>h.slice(0,8).toUpperCase();

export function archive(root,index) {
  function ref(key) {
    const entry=index[key];
    requireThat(entry,'索引无此编号 '+key);
    return path.resolve(root,entry.file);
  }
  function verified(key) {
    const file=ref(key),bytes=fs.readFileSync(file),m=index[key];
    requireThat(bytes.length===m.bytes && digest(bytes)===m.sha256,'存档不同 '+file);
    return file;
  }
  function payload(key,compare=false) {
    const file=verified(key),m=readJSON(file),dir=path.dirname(file);
    const parts=[...m.files,...(m.backend?.files??[])];
    const matches={same:0,baseline:0,absent:0,other:0,drift:[]};
    for(const p of parts) {
      const b=fs.readFileSync(path.resolve(dir,p.payload));
      requireThat(b.length===p.bytes && digest(b)===p.sha256,'载荷不同 '+p.payload);
      if(compare){
        const host=path.resolve(root,p.payload.startsWith('backend/')?m.backend.target:m.target,p.rel);
        const h=fs.existsSync(host)?digest(fs.readFileSync(host)):'';
        const state=!h?'absent':h===p.sha256?'same':h===p.basedOn?'baseline':'other';
        matches[state]++;
        if(state==='other'||(state==='absent'&&p.basedOn)) matches.drift.push({host,actual:h?shortHash(h):'absent',basedOn:p.basedOn?shortHash(p.basedOn):'add'});
      }
    }
    return {dir,files:m.files,backend:m.backend?.files?.length??0,parts:parts.length,matches};
  }
  return {ref,verified,payload};
}

export function doctor(root,index,keys) {
  const a=archive(root,index),bad=[],found=[];
  for(const key of keys.length?keys:Object.keys(index)) {
    try {found.push({key,sha8:shortHash(index[key].sha256),file:a.verified(key)})}
    catch(e){bad.push(key+' '+e.message)}
  }
  const result={checked:found.length,bad};
  if(keys.length) result.found=found;
  else {
    result.root=root;result.node=process.version;result.versions={};
    for(const id of ['r3','m5']){
      try {const p=a.payload(id,true);result.versions[id]={payload:p.parts,installed:p.matches}}
      catch(e){bad.push(e.message)}
    }
    result.editor={};
    for(const id of ['editor','main']) {
      const live=path.join(root,'_local3d/client/resource/scene-env-editor',path.basename(a.ref(id)));
      const h=fs.existsSync(live)?digest(fs.readFileSync(live)):'';
      result.editor[id]={local:h?shortHash(h):'absent',candidate:shortHash(index[id].sha256),same:h===index[id].sha256};
    }
  }
  return result;
}

// Only load the verified archived modules. Never import a user-supplied sketch or map.
export async function replay(root,index) {
  const a=archive(root,index),r=a.payload('r3'),m=a.payload('m5');
  const json=id=>readJSON(a.verified(id));
  const report=json('surface'),stations=json('path'),top=json('topology'),log=json('start');
  const rsrc=path.join(r.dir,'payload/resource/scene-bloodriver');
  const msrc=path.join(m.dir,'payload/resource/lab');
  const same=r.files.filter(e=>m.files.some(f=>f.rel===e.rel&&f.sha256===e.sha256));
  requireThat(r.parts===25 && m.parts===37 && same.length===24,'场景与玩法组合不符');
  const nav=readJSON(path.join(msrc,'nav/bloodriver.nav.json'));
  const map=readJSON(path.join(msrc,'maps/bloodriver.json'));
  const course=await import(pathToFileURL(path.join(rsrc,'course.js')));
  const {terrain}=await import(pathToFileURL(path.join(rsrc,'land.js')));
  const {route}=await import(pathToFileURL(path.join(msrc,'mainline/route.js')));
  const land=terrain(),source=fs.readFileSync(a.verified('classes'));
  const s={schema:'scene-sketch/1',id:map.id,title:map.title+' · R3 × M5b',size:[100,100],cell:.25,
    zones:['石蒜浅滩','沉楼旧街','瀑沿石径','赤月殿前'],
    path:course.path.map(({x,z,r},i)=>{
      const q=land.sample(x,z),old=stations[i];
      requireThat(q.walk && old.valid && Math.abs(x+50-old.mapX)<1e-6 && Math.abs(z+50-old.mapZ)<1e-6 &&
        Math.abs(q.y-old.y)<1e-6,'中心线样点变化 '+i);
      return [x+50,z+50,q.y,r];
    }),
    gates:course.gates.map(g=>[g.x+50,g.z+50,2*g.half,.5]),features:[],
    anchors:top.anchors.map(([id,zone,x,z])=>{
      const kind=id.split('-')[0],spawn=log.events.find(e=>e.event==='spawn'&&e.id===id);
      const o={id,kind,zone:zone+1,at:[x/100,z/100],range:kind==='camp'?6:kind==='keeper'?8:3};
      if(kind==='camp') o.offsets=spawn.bodies.map(b=>[(b[2]-x)/100,(b[3]-z)/100]);
      return o;
    })};
  const {binary}=paired(s,map,nav),types=new Uint8Array(nav.cols*nav.rows);
  for(let i=0;i<types.length;i++){
    const v=land.support((i%nav.cols+.5)*s.cell-50,(Math.floor(i/nav.cols)+.5)*s.cell-50);
    requireThat((v.kind<2)===!!v.walk && Number.isInteger(v.kind) && v.kind>=0 && v.kind<6,'支撑分类矛盾 '+i);
    types[i]=v.kind;
  }
  const generated=pack(types,v=>v<2),surface=digest(new Float32Array(land.p));
  requireThat(source.equals(types) && binary.equals(generated) && digest(generated)===report.sha && surface===report.surface,'逐格支撑、分类、导航或地表指纹变化');
  const audit=inspect(s,types),grid=route(nav,binary,course,map.spawns.player);
  requireThat(Buffer.from(grid.zone).equals(audit.first),'分区与 M5b 不符');
  const records=['start','gate-1','gate-2','gate-3','gate-4'].map(key=>{
    const row=log.cells.find(v=>v.key===key),open=row.q.through,st=audit.summary.states[open];
    const visible=pack(audit.first,z=>z<=open),fog=pack(audit.fog,z=>z>open),bits=Buffer.alloc(binary.length);
    grid.fog(bits,open);
    requireThat(st.reachable===grid.counts[open] && st.reachable===top.scan[open].reachable &&
      st.reachable===row.q.reachable && digest(visible)===row.bits && fog.equals(bits) && st.hidden===row.q.view.hidden,'可达或雾读回不符 '+key);
    return {key,open,walkSHA8:shortHash(row.bits),hidden:st.hidden};
  });
  const run=trace(log,nav.pxPerMeter),sim=run.summary;
  requireThat(sim.autoOrders===4 && sim.alerted===5 && sim.paid===2 && sim.firstBoss===4 && sim.complete,'固定战斗记录复算不符');
  const proofs={r3:r.parts,frontend:m.files.length,backend:m.backend,unchanged:same.length,
    terrain:shortHash(surface),raw:shortHash(digest(generated)),classes:shortHash(digest(types)),
    groundTris:land.idx.length/3,props:land.props.length,boxes:land.boxes.length,
    slopeFromNormals:rounded(Math.max(...stations.map(p=>p.grade))),records};
  return {s,audit,proofs,run};
}
