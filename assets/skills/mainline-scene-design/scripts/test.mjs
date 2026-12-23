// Read-only smoke tests for the standalone planner. No archives or running game required.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {inspect, paired, pack} from './geometry.mjs';
import {trace} from './trace.mjs';

const demo=JSON.parse(fs.readFileSync(new URL('../assets/plan.json',import.meta.url),'utf8'));
const good=inspect(demo);
assert.deepEqual(good.summary.issues,[]);
assert.deepEqual(good.summary.states.map(q=>[q.reachable,q.hidden]),[[1975,8879],[4000,4661],[5916,0]]);
assert(good.summary.cuts.every(g=>g.cut4&&g.cut8));
assert.equal(good.summary.sites.reduce((n,v)=>n+v.slots,0),9);
const change=fn=>{const s=structuredClone(demo);fn(s);return inspect(s).summary};
assert(change(s=>s.gates[0][2]=1).issues.some(t=>t.includes('封口')));
assert(change(s=>s.gates.reverse()).issues.length>0);
assert(change(s=>s.anchors[0].zone=3).issues.some(t=>t.includes('camp-1-1')));
assert(change(s=>s.anchors[0].offsets[1]=[0,9]).issues.some(t=>t.includes('站位')));
assert(change(s=>s.features.push({kind:'solid',id:'脚下石',rect:[6,44,2,2]})).issues.some(t=>t.includes('出生')));
assert.throws(()=>change(s=>s.path[1]=s.path[0]),/长度为零/);
assert.throws(()=>change(s=>s.anchors[1].id=s.anchors[0].id),/重复/);
assert.throws(()=>change(s=>s.features[0].rect[0]=-1),/越界/);
assert.throws(()=>change(s=>s.cell=.31),/整除/);

const {w,h,walkable}=good.summary;
const map={schema:'lab-map/1',id:demo.id,map:{w:6400,h:5200,cellPx:50,pxPerMeter:100,worldOrigin:{x:-32,z:-26}},spawns:{player:{x:600,y:4400}}};
const nav={schema:'lab-nav-bitmap/1',id:demo.id,mapW:6400,mapH:5200,cellPx:50,pxPerMeter:100,cols:w,rows:h,origin:{x:0,y:0},coordSpace:'map',
  walkableCells:walkable,dataBase64:pack(good.first,v=>v!==255).toString('base64')};
assert.deepEqual(inspect(demo,paired(demo,map,nav).types).first,good.first);
for(const wrong of [{id:'stale'},{origin:{x:1,y:1}},{cols:h},{pxPerMeter:50},{coordSpace:'world'},{dataBase64:'AA=='},{walkableCells:2}])
  assert.throws(()=>paired(demo,map,{...nav,...wrong}));
assert.throws(()=>paired(demo,{...map,spawns:{player:{x:610,y:4400}}},nav),/出生/);
assert.deepEqual([...pack([1,0,0,0,0,0,0,1,1],Boolean)],[129,1]);

const mini={...demo,size:[3,3],cell:1,zones:['区'],path:[[2.5,.5,0,.4],[.5,1.5,0,.4]],features:[],anchors:[],gates:[]};
assert.equal(inspect(mini,Uint8Array.of(4,4,0,0,4,4,4,4,4)).summary.orphan,1); // row wrap
const diagonal=inspect({...mini,path:[[.5,.5,0,.4],[2.5,1.5,0,.4]],zones:['甲','乙'],gates:[[1.5,.5,1,1]]},
  Uint8Array.of(0,0,4,4,0,0,4,4,4)).summary;
assert.deepEqual([diagonal.cuts[0].cut4,diagonal.cuts[0].cut8],[true,false]);
assert(diagonal.issues.length>0);

const id='camp-1';
const run=trace({tracking:['world_ms','xPx','yPx','engaged'],track:[[2,50,25,0],[4,0,0,1]],
  events:[{event:'spawn',id,t:0,bodies:[[17]]},{event:'aggro',id,t:1,remaining:1},{event:'leave',id,t:3}],
  last:{camps:[{id,boss:false,x:50,y:25,radius:600,left:1}]},native:{picked:[[0,2,50,25,17,350,25]]}});
assert.equal(run.summary.points[0].pickedM,3);
assert.equal(run.summary.points[0].engagedSamples,0);
assert.equal(run.summary.paid,0);
assert.throws(()=>trace({}),/轨迹/);
console.log('PASS · 草图、两类封门、站位、位图往返、输入异常、跨行与选敌反例');
