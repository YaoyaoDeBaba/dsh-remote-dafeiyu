// Pure geometry. Input units are map metres, not centred scene metres.
export function requireThat(ok, reason) {
  if (!ok) throw new Error(reason);
}

const tuple = (x, n) => Array.isArray(x) && x.length === n && x.every(Number.isFinite);
const token = s => typeof s === 'string' && s.trim().length > 0 && s.length <= 96 && !/[\u0000-\u001f]/.test(s);
const inBounds = (s, [x,z]) => x >= 0 && z >= 0 && x < s.size[0] && z < s.size[1];
const nearEq = (a,b) => Math.abs(a-b) < 1e-7;
export const rounded = v => Math.round(v*1000)/1000;
export const distance = ([x,z],[a,b]) => Math.hypot(x-a,z-b);

export function validate(s) {
  requireThat(s?.schema === 'scene-sketch/1' && token(s.id) && token(s.title), '需要 scene-sketch/1、id 和 title');
  requireThat(tuple(s.size,2) && s.size.every(v => v > 0 && v <= 10000) &&
    Number.isFinite(s.cell) && s.cell >= .01, 'size 或 cell 非法');
  const [w,h] = s.size.map(v => Math.round(v/s.cell));
  requireThat(w>=2 && h>=2 && Math.max(w,h)<=4096 && w*h<=2e6 &&
    s.size.every((v,i)=>nearEq(v,[w,h][i]*s.cell)), '地图须按格整除，单边 2–4096 格、总计不超过 200 万格');
  requireThat(Array.isArray(s.zones) && s.zones.length>=1 && s.zones.length<=12 &&
    s.zones.every(token) && new Set(s.zones).size===s.zones.length, '需要 1–12 个不同区名');
  requireThat(Array.isArray(s.path) && s.path.length>=2 && s.path.length<=4096, 'path 需要 2–4096 站');
  let length=0, peak=0;
  for (const [i,p] of s.path.entries()) {
    requireThat(tuple(p,4) && inBounds(s,p) && Math.abs(p[2])<=10000 && p[3]>0 && p[3]<=Math.max(...s.size), '路径越界或列错误，站 '+(i+1));
    if (!i) continue;
    const a=s.path[i-1], run=distance(p,a);
    requireThat(run>1e-7,'路径水平投影长度为零，站 '+(i+1));
    length+=run;
    peak=Math.max(peak,Math.atan(Math.abs(p[2]-a[2])/run)*180/Math.PI);
  }
  requireThat(length/s.cell < 2e6, '路径采样超限');
  function rect(r,name) {
    requireThat(tuple(r,4) && r[2]>0 && r[3]>0 && r.slice(0,2).every((v,i)=>
      v-r[i+2]/2>=-1e-7 && v+r[i+2]/2<=s.size[i]+1e-7),name+' 矩形越界或尺寸无效');
  }
  requireThat(Array.isArray(s.gates) && s.gates.length===s.zones.length-1,'直线关卡的门数必须是区数减一');
  s.gates.forEach((r,i)=>rect(r,'门 '+(i+1)));
  requireThat(Array.isArray(s.features) && s.features.length<=1024 && Array.isArray(s.anchors) && s.anchors.length<=512,'features 或 anchors 列表缺失或超限');
  const ids=new Set();
  for (const o of [...s.features,...s.anchors]) {
    requireThat(token(o?.id) && !ids.has(o.id),'无效或重复 ID '+o?.id);
    ids.add(o.id);
  }
  for (const f of s.features) {
    requireThat(['shallow','deep','cliff','solid','void'].includes(f.kind),'未知地貌 '+f.id);
    rect(f.rect,f.id);
  }
  for (const a of s.anchors) {
    requireThat(['camp','chest','keeper'].includes(a.kind) && Number.isInteger(a.zone) && a.zone>=1 && a.zone<=s.zones.length &&
      tuple(a.at,2) && inBounds(s,a.at) && Number.isFinite(a.range) && a.range>0 && a.range<=Math.max(...s.size),'点位无效 '+a.id);
    if (a.offsets!==undefined) requireThat(a.kind==='camp' && Array.isArray(a.offsets) && a.offsets.length>0 && a.offsets.length<=32 &&
      a.offsets.every(p=>tuple(p,2) && inBounds(s,[a.at[0]+p[0],a.at[1]+p[1]])), '编队偏移无效 '+a.id);
  }
  return {w,h,n:w*h,lengthM:rounded(length),peakDeg:rounded(peak)};
}

// Include cell centres inside [left, right) × [top, bottom).
function paint(w,h,c,[x,z,b,d],fn) {
  const edge=v=>Math.ceil(v/c-.5-1e-9);
  const left=Math.max(0,edge(x-b/2)), right=Math.min(w,edge(x+b/2));
  const top=Math.max(0,edge(z-d/2)), bottom=Math.min(h,edge(z+d/2));
  for(let j=top;j<bottom;j++) for(let i=left;i<right;i++) fn(j*w+i);
}

function sketch(s,{w,h,n}) {
  const types=new Uint8Array(n).fill(4);
  // Union of variable-width segments with round caps. Heights only enter the slope report.
  for(let i=1;i<s.path.length;i++) {
    const [x,z,,a]=s.path[i-1], [X,Z,,b]=s.path[i], dx=X-x,dz=Z-z,q=dx*dx+dz*dz;
    const pad=Math.max(a,b)*2+s.cell;
    paint(w,h,s.cell,[(x+X)/2,(z+Z)/2,Math.abs(dx)+pad,Math.abs(dz)+pad],k=>{
      const u=(k%w+.5)*s.cell-x, v=(Math.floor(k/w)+.5)*s.cell-z;
      const t=Math.min(1,Math.max(0,(u*dx+v*dz)/q));
      if((u-dx*t)**2+(v-dz*t)**2<=(a+(b-a)*t)**2) types[k]=0;
    });
  }
  const codes={shallow:1,deep:2,cliff:3,void:4,solid:5};
  for(const f of s.features) paint(w,h,s.cell,f.rect,k=>{
    if(f.kind!=='shallow'||types[k]<2) types[k]=codes[f.kind];
  });
  return types;
}

export function paired(s,map,nav) {
  const {w,h,n}=validate(s),m=map?.map,scale=m?.pxPerMeter,p=map?.spawns?.player;
  requireThat(map?.schema==='lab-map/1' && nav?.schema==='lab-nav-bitmap/1' &&
    map.id===nav.id && s.id===map.id,'草图、地图与导航的 ID 或 schema 不匹配');
  requireThat(nav.coordSpace==='map' && nav.origin?.x===0 && nav.origin?.y===0,'只支持 map 坐标、原点为零的全图导航');
  requireThat(Number.isFinite(m?.worldOrigin?.x) && Number.isFinite(m?.worldOrigin?.z) &&
    Number.isFinite(scale) && scale>0 && nav.pxPerMeter===scale && nav.cols===w && nav.rows===h &&
    m.cellPx===nav.cellPx && nearEq(m.cellPx,s.cell*scale) && m.w===nav.mapW && m.h===nav.mapH &&
    nearEq(m.w,s.size[0]*scale) && nearEq(m.h,s.size[1]*scale),'地图尺寸、原点或单位与草图不符');
  requireThat(nearEq(p?.x,s.path[0][0]*scale) && nearEq(p?.y,s.path[0][1]*scale),'出生点与草图首站不一致');
  const str=nav.dataBase64;
  requireThat(typeof str==='string' && str.length===4*Math.ceil(n/24),'位图编码长度错误');
  const binary=Buffer.from(str,'base64');
  requireThat(binary.length===Math.ceil(n/8) && binary.toString('base64')===str &&
    (!(n%8) || !(binary.at(-1)>>(n%8))),'位图 Base64 或尾位不规范');
  const types=new Uint8Array(n);
  let count=0;
  for(let i=0;i<n;i++){
    const walk=(binary[i>>3]>>(i&7))&1;
    types[i]=walk?0:4;
    count+=walk;
  }
  requireThat(count===nav.walkableCells,'位图与 walkableCells 不一致');
  return {types,binary};
}

export function pack(values,check) {
  const data=Buffer.alloc(Math.ceil(values.length/8));
  for(let k=0;k<values.length;k++) if(check(values[k])) data[k>>3]|=1<<(k&7);
  return data;
}

function flood(types,w,h,start,mask,diagonal) {
  const seen=new Uint8Array(types.length),queue=new Int32Array(types.length);
  let len=0;
  function add(k) {
    if (k>=0 && k<types.length && types[k]<2 && !mask[k] && !seen[k]) {
      seen[k]=1;queue[len++]=k;
    }
  }
  add(start);
  for(let j=0;j<len;j++) {
    const k=queue[j],x=k%w;
    add(k-w);add(k+w);
    if(x>0) {add(k-1);if(diagonal){add(k-w-1);add(k+w-1)}}
    if(x<w-1) {add(k+1);if(diagonal){add(k-w+1);add(k+w+1)}}
  }
  return {seen,count:len};
}

// Appearance extends from the nearest reached bank. Walkability stays untouched.
function extend(first,w) {
  const v=first.slice(),q=new Int32Array(v.length);
  let n=0;
  for(let i=0;i<v.length;i++) if(v[i]!==255) q[n++]=i;
  function add(i,z) { if(v[i]===255){v[i]=z;q[n++]=i} }
  for(let j=0;j<n;j++){
    const k=q[j],z=v[k];
    if(k%w) add(k-1,z);
    if(k%w<w-1) add(k+1,z);
    add(k-w,z);add(k+w,z);
  }
  return v;
}

export function inspect(s,input) {
  const dims=validate(s),{w,h,n}=dims,c=s.cell,types=input??sketch(s,dims);
  const idx=([x,z])=>Math.floor(z/c)*w+Math.floor(x/c);
  const start=idx(s.path[0]),end=idx(s.path.at(-1));
  const issues=[],notes=[],first=new Uint8Array(n).fill(255),mask=new Uint8Array(n);
  const counts=[0,0,0,0,0,0], states=[],cuts=[];
  requireThat(types.length===n,'网格长度异常');
  for(const t of types){requireThat(t<=5,'地表类别异常');counts[t]++}
  const walkable=counts[0]+counts[1];
  if(types[start]>1||types[end]>1) issues.push('出生或终点被挡');
  const walls=(gates)=>{
    mask.fill(0);
    for(const g of gates) paint(w,h,c,g,k=>{mask[k]=1});
  };
  for(let j=0;j<s.gates.length;j++) {
    walls([s.gates[j]]);
    const a=flood(types,w,h,start,mask,false),b=flood(types,w,h,start,mask,true);
    cuts.push({gate:j+1,reachable:a.count,cut4:!a.seen[end],cut8:!b.seen[end]});
    if(mask[start] || mask[end] || !a.count || a.seen[end] || b.seen[end])
      issues.push('门 '+(j+1)+' 单独闭合时压端点、未封口或可斜穿');
  }
  for(let open=0;open<s.zones.length;open++){
    walls(s.gates.slice(open));
    const a=flood(types,w,h,start,mask,false),b=flood(types,w,h,start,mask,true);
    for(let k=0;k<n;k++) if(a.seen[k] && first[k]===255) first[k]=open;
    states.push({open,reachable:a.count,diagonal:b.count,end:!!a.seen[end]});
    if(!a.count || (open>0 && states[open-1].reachable>=a.count)) issues.push('开 '+open+' 门后未增加可达格');
    if(!!a.seen[end] !== (open===s.gates.length)) issues.push('开 '+open+' 门时终点可达性不符');
    if(a.count!==b.count) notes.push('开 '+open+' 门时有 '+(b.count-a.count)+' 格仅斜接，可查细缝');
    for(const a of s.anchors) if(a.zone>open+1 && b.seen[idx(a.at)]) issues.push(a.id+' 可提前抵达，开门数 '+open);
  }
  const orphan=walkable-states.at(-1).reachable;
  if(orphan) issues.push('全开仍有 '+orphan+' 格与出生断开');
  const fog=extend(first,w);
  for(const state of states) {
    state.hidden=0;
    for(const z of fog) if(z>state.open) state.hidden++;
  }
  const zone=p=>first[idx(p)]===255?0:first[idx(p)]+1;
  const sites=[],footprints=new Map();
  for(const [j,z] of s.zones.entries()) {
    const count=s.anchors.filter(a=>a.zone===j+1&&a.kind==='keeper').length;
    if(count!==1) notes.push(z+' 有 '+count+' 个守点，核对该区放行规则');
  }
  for(const a of s.anchors) {
    const actual=zone(a.at);
    if(actual!==a.zone) issues.push(a.id+' 预计第 '+a.zone+' 区，实际 '+(actual||'不可达'));
    const offsets=a.offsets??[];
    for(const [i,[dx,dz]] of offsets.entries()) {
      const p=[a.at[0]+dx,a.at[1]+dz],k=idx(p),steps=Math.max(1,Math.ceil(Math.hypot(dx,dz)*2/c));
      const tag=a.id+'#'+(i+1);
      if(footprints.has(k)) issues.push(tag+' 与 '+footprints.get(k)+' 共用出生格');
      footprints.set(k,tag);
      for(let j=0;j<=steps;j++){
        if(zone([a.at[0]+j/steps*dx,a.at[1]+j/steps*dz])!==a.zone){
          issues.push(tag+' 站位或到营心的直线被阻挡');break;
        }
      }
    }
    sites.push({id:a.id,kind:a.kind,zone:actual,expected:a.zone,slots:offsets.length});
  }
  let blocked=0;
  for(let i=1;i<s.path.length;i++){
    const a=s.path[i-1],b=s.path[i],steps=Math.ceil(distance(a,b)*2/c);
    for(let k=0;k<steps;k++) if(!zone([a[0]+(b[0]-a[0])*k/steps,a[1]+(b[1]-a[1])*k/steps])) blocked++;
  }
  if(blocked) notes.push('中心线 '+blocked+' 个采样不通，查局部绕行与实际宽度');
  const summary={...dims,counts,walkable,orphan,blocked,states,cuts,sites,issues,notes};
  const encode=bytes=>Buffer.from(bytes).toString('base64');
  return {summary,first,fog,layers:{types:encode(types),first:encode(first),fog:encode(fog)}};
}
