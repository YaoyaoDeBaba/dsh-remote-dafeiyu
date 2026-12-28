// Node 22.2+ / no packages, network, child processes or writes to the game.
// Paths are relative to one work folder. All generated outputs are create-only.
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {crc32} from 'node:zlib';
import {checkFrame, sameView, keyOf, digest} from './probes.mjs';

const txt=s=>typeof s==='string' && s.trim().length>0;
const list=(a,fn)=>Array.isArray(a) && a.length>0 && a.every(fn);
const unique=a=>new Set(a).size===a.length;
const hash=s=>typeof s==='string' && /^[A-F0-9]{64}$/.test(s);
const tag=s=>typeof s==='string' && /^[A-Za-z0-9_-]{1,36}$/.test(s);
const file=(dir,f)=>{
  assert(txt(f)&&!/[:\\\x00-\x1f]/.test(f)&&f.split('/').every(s=>s && s!=='.' && s!=='..'),'路径须为工作目录内的相对路径');
  const root=fs.realpathSync(dir);
  let cur=root;
  for(const part of f.split('/')){
    cur=path.join(cur,part);
    if(fs.existsSync(cur))assert(!fs.lstatSync(cur).isSymbolicLink(),'拒绝链接 '+f);
  }
  return cur;
};
const exists=(dir,f)=>fs.existsSync(file(dir,f));
const read=(dir,f)=>fs.readFileSync(file(dir,f));
const json=(dir,f)=>JSON.parse(read(dir,f).toString('utf8').replace(/^\uFEFF/,''));
const save=(dir,f,v)=>fs.writeFileSync(file(dir,f),v,{flag:'wx'});
const pretty=v=>JSON.stringify(v,null,2)+'\n';
export function pngInfo(b){
  assert(b.length>45 && b.subarray(0,8).toString('hex')==='89504e470d0a1a0a' &&
    b.toString('ascii',12,16)==='IHDR' && b.toString('ascii',b.length-8,b.length-4)==='IEND','需要完整的 PNG 原文件');
  const w=b.readUInt32BE(16),h=b.readUInt32BE(20);
  assert(w&&h,'PNG 尺寸无效');
  let idat=false;
  for(let i=8;i<b.length;){
    assert(i+12<=b.length,'PNG 块截断');
    const n=b.readUInt32BE(i),end=i+8+n,type=b.toString('ascii',i+4,i+8);
    assert(end+4<=b.length && crc32(b.subarray(i+4,end))===b.readUInt32BE(end),'PNG 块校验失败 '+type);
    if(type==='IDAT'&&n>0)idat=true;
    if(type==='IEND')assert(n===0&&end+4===b.length,'PNG 尾部无效');
    i=end+4;
  }
  assert(idat,'PNG 无图像数据');
  return {width:w,height:h,sha256:digest(b)};
}
export function loadBrief(dir){
  const b=json(dir,'brief.json');
  assert(b.version===1&&txt(b.scene)&&txt(b.baseline),'缺少场景或基线');
  assert.equal(b.prompt,'次世代二次元3D风格','本工艺只传约定的完整风格词');
  assert(list(b.models,v=>txt(v)&&v===v.trim()&&!/[\r\n]/.test(v))&&unique(b.models),'须列出唯一的模型显示名');
  assert(list(b.points,p=>txt(p.title)&&Number.isSafeInteger(p.at)&&p.at>=0&&Array.isArray(p.focus)&&
    p.focus.length===3&&p.focus.every(Number.isFinite)) && unique(b.points.map(p=>p.at)),'需唯一的机位与脚底锚点');
  assert(list(b.zoom,v=>Number.isFinite(v)&&v>0)&&unique(b.zoom)&&b.zoom.includes(100),'需含 100% 的缩放列表');
  return b;
}
export function loadFrames(dir,sub,brief){
  assert(['before','after','control'].includes(sub));
  const data=json(dir,sub+'/frames.json');
  assert(data.version===1&&txt(data.build)&&data.scene===brief.scene&&Array.isArray(data.frames),'帧清单与场景不一致');
  if(sub==='before')assert.equal(data.build,brief.baseline,'基线不一致');
  if(sub==='after')assert.notEqual(data.build,brief.baseline,'候选版本号不能与基线相同');
  assert.equal(data.frames.length,brief.zoom.length*brief.points.length,sub+' 帧数不符');
  for(const [p,hash] of Object.entries(brief.pins?.[sub]||{}))assert.equal(data.loaded?.[p],hash,'版本摘要不一致 '+p);
  const map=new Map();
  for(const f of data.frames){
    const k=keyOf(f),p=brief.points.find(a=>a.at===f.at);
    assert(p&&brief.zoom.includes(f.zoom)&&!map.has(k),sub+' 多余或重复的帧 '+k);
    checkFrame(f,brief.camera);
    assert(p.focus.every((v,i)=>Math.abs(v-f.focus[i])<1e-6),k+' 锚点偏离标定');
    const src=sub+'/'+f.at+'-'+f.zoom+'.png',img=pngInfo(read(dir,src));
    assert.equal(img.sha256,f.sha256,'截图摘要不一致 '+src);
    assert(img.width===brief.camera.width&&img.height===brief.camera.height,'截取 canvas 原幅 '+src);
    map.set(k,{...f,src});
  }
  return {build:data.build,map};
}
export function makePlan(dir){
  const b=loadBrief(dir),before=loadFrames(dir,'before',b);
  const jobs=[];
  for(const model of b.models)for(const p of b.points){
    const f=before.map.get(p.at+'@100');
    const j={scene:b.scene,baseline:b.baseline,at:p.at,model,prompt:b.prompt,source:f.src,sourceSHA256:f.sha256};
    jobs.push({...j,job:digest(JSON.stringify(j)).slice(0,16),
      args:['generate-image','--model',model,'--prompt',b.prompt,'--image',f.src,'--team-id','<本次空间ID>']});
  }
  assert(unique(jobs.map(j=>j.job)),'重复任务');
  return {dryRun:true,submissions:0,jobs};
}
export function attach(dir,job,id,source,settings='default'){
  assert(tag(id)&&txt(settings),'参考编号或参数不合法');
  if(exists(dir,'decision.json'))assert.equal(json(dir,'decision.json').approval,'pending','本轮已评审，请新建一轮');
  const j=makePlan(dir).jobs.find(v=>v.job===job);
  assert(j,'任务摘要不匹配，请核对源帧、模型和提示词');
  const bytes=fs.readFileSync(source),image=pngInfo(bytes);
  assert(![...loadFrames(dir,'before',loadBrief(dir)).map.values()].some(v=>v.sha256===image.sha256),'源帧不能当作生成图');
  const ref={id,job,at:j.at,sourceSHA256:j.sourceSHA256,model:j.model,prompt:j.prompt,settings,...image};
  const sub='refs/'+id;
  assert(!exists(dir,sub),'参考编号已存在 '+id);
  if(exists(dir,'refs'))for(const name of fs.readdirSync(file(dir,'refs'))){
    assert.notEqual(json(dir,'refs/'+name+'/meta.json').sha256,image.sha256,'同图已经登记');
  }
  fs.mkdirSync(file(dir,'refs'),{recursive:true});
  fs.mkdirSync(file(dir,sub));
  save(dir,sub+'/original.png',bytes);save(dir,sub+'/meta.json',pretty(ref));
  return ref;
}
export function readRefs(dir,plan){
  if(!exists(dir,'refs'))return [];
  const result=[];
  for(const id of fs.readdirSync(file(dir,'refs')).sort()){
    assert(tag(id),'无效参考目录 '+id);
    const base='refs/'+id, r=json(dir,base+'/meta.json');
    const j=plan.jobs.find(v=>v.job===r.job);
    assert(j&&r.id===id&&r.model===j.model&&r.at===j.at&&r.prompt===j.prompt&&r.sourceSHA256===j.sourceSHA256&&txt(r.settings),'参考与源帧不匹配 '+id);
    const src=base+'/original.png',img=pngInfo(read(dir,src));
    assert(img.sha256===r.sha256&&img.width===r.width&&img.height===r.height,'参考图内容或尺寸已变 '+id);
    assert(!plan.jobs.some(v=>v.sourceSHA256===img.sha256),'参考图与源帧重复');
    result.push({...r,src});
  }
  assert(unique(result.map(v=>v.sha256)),'参考图重复登记');
  return result;
}
export function referenceLock(refs){
  return digest(JSON.stringify(refs.map(r=>[r.id,r.job,r.sourceSHA256,r.settings,r.sha256])));
}
export function checkDecision(d,refs){
  assert(d.version===1&&d.approval==='approved','待选图或未获准回改');
  assert.equal(d.referenceLock,referenceLock(refs),'送审参考图或记录有变，请重新核对选图');
  assert(list(d.selection,id=>refs.some(r=>r.id===id))&&unique(d.selection),'需记录获选的参考图编号');
  assert(list(d.actions,a=>list(a.refs,r=>d.selection.includes(r))&&
    ['target','observation','change','avoid','test'].every(k=>txt(a[k]))),'缺少参考、观察、改法、保留项或验证办法');
  assert(d.selection.every(id=>d.actions.some(a=>a.refs.includes(id))),'有已选图未说明用法');
  assert(txt(d.rollback)&&Array.isArray(d.unverified)&&d.unverified.every(txt),'需要回滚和未验说明');
}
export function checkEvidence(e,before,after){
  assert(e.version===1&&e.before===before&&e.after===after,'验收对象不符');
  for(const k of ['surface','terrain','collision']){
    const g=e.geometry[k];
    assert(hash(g.before)&&g.before===g.after,k+' 摘要有变');
  }
  assert(Number.isSafeInteger(e.geometry.surface.samples)&&e.geometry.surface.samples>0,'缺少地表采样');
  assert.deepEqual(e.errors,[],'运行错误');
  assert(e.occlusion.tested>0&&Number.isInteger(e.occlusion.tested)&&e.occlusion.wrongWay===0,'遮挡异常或未验');
  const pos=v=>Number.isFinite(v)&&v>0;
  const positiveInt=v=>Number.isSafeInteger(v)&&v>0;
  assert(list(e.effectSites,p=>txt(p.name)&&[p.t0,p.t1,p.animated].every(positiveInt)&&p.lost===0)&&
    unique(e.effectSites.map(p=>p.name)),'动态或遮挡证据不足');
  const pf=e.performance;
  assert(txt(pf.platform)&&[pf.frames,pf.calls].every(positiveInt)&&[pf.fps,pf.p95].every(pos),'性能记录缺失');
  assert(list(e.files,f=>txt(f.path)&&hash(f.after)&&(hash(f.before)||f.before===null)&&f.before!==f.after)&&
    unique(e.files.map(f=>f.path)),'变更清单缺失或重复');
}
export function inspect(dir,final=false){
  const brief=loadBrief(dir),plan=makePlan(dir),refs=readRefs(dir,plan);
  const before=loadFrames(dir,'before',brief);
  const d=exists(dir,'decision.json')?json(dir,'decision.json'):null;
  const accepted=d?.approval==='approved';
  if(d)assert(['pending','approved','rejected'].includes(d.approval),'评审状态无效');
  if(final||accepted)checkDecision(d||{},refs);
  if(final||exists(dir,'after/frames.json'))assert(accepted,'未获准使用参考图，不合并候选');
  function aligned(sub){
    const batch=loadFrames(dir,sub,brief);
    for(const [k,f] of before.map)sameView(f,batch.map.get(k));
    if(sub==='after')for(const f of batch.map.values())assert(!refs.some(r=>f.sha256===r.sha256),'概念图不可当作实机帧');
    return batch;
  }
  const control=exists(dir,'control/frames.json')?aligned('control'):null;
  const after=exists(dir,'after/frames.json')?aligned('after'):null;
  const evidence=exists(dir,'evidence.json')?json(dir,'evidence.json'):null;
  if(final||evidence){
    assert(after&&evidence,'缺少回改帧或验收数据');checkEvidence(evidence,before.build,after.build);
    assert(after&&Array.from(before.map).some(([k,f])=>f.sha256!==after.map.get(k).sha256),'未检测出实机差异');
  }
  const rows=brief.points.map(p=>({...p,refs:refs.filter(r=>r.at===p.at),
    frames:brief.zoom.map(z=>{
      const k=p.at+'@'+z;
      return {zoom:z,before:before.map.get(k),control:control?.map.get(k),after:after?.map.get(k)};
    })}));
  return {brief,rows,decision:accepted?d:null,evidence,builds:{before:before.build,after:after?.build,control:control?.build},
    state:evidence?'evidence-checked':after?'candidate':accepted?'selected':(d?.approval||'pending'),
    summary:{jobs:plan.jobs.length,refs:refs.length,referenceLock:referenceLock(refs),selected:accepted?d.selection:[],pairs:after?.map.size??0}};
}
export function render(data){
  const html=fs.readFileSync(new URL('../assets/review.html',import.meta.url),'utf8');
  const safe=JSON.stringify(data).replaceAll('<','\\u003c').replaceAll('>','\\u003e').replaceAll('&','\\u0026');
  return html.replace('/*SCENE_REPORT*/null',()=>safe);
}
function main([op,name,...args]){
  const help='node workflow.mjs plan DIR | attach DIR JOB ID PNG [SETTINGS] | review DIR [NAME.html] | draft DIR | check DIR';
  if(!op||op==='--help'){console.log(help);return;}
  assert(txt(name),help);
  const dir=fs.realpathSync(name);
  if(op==='plan'){
    assert(!args.length,help);
    const plan=makePlan(dir),refs=readRefs(dir,plan);
    for(const j of plan.jobs)j.registered=refs.filter(r=>r.job===j.job).map(r=>r.id);
    console.log(pretty(plan));return;
  }
  if(op==='draft'){
    assert(!args.length,help);
    const refs=readRefs(dir,makePlan(dir));
    assert(refs.length,'尚无参考图');
    const d=JSON.parse(fs.readFileSync(new URL('../assets/decision.json',import.meta.url),'utf8'));
    d.referenceLock=referenceLock(refs);
    save(dir,'decision.json',pretty(d));console.log('pending',d.referenceLock);return;
  }
  if(op==='attach'){assert(args.length===3||args.length===4,help);console.log(pretty(attach(dir,...args)));return;}
  assert(['review','check'].includes(op),help);
  const data=inspect(dir,op==='check');
  if(op==='review'){
    const out=args[0]||'review.html';
    assert(args.length<=1&&/^[a-zA-Z0-9_-]+\.html$/.test(out),'只允许当前目录内的独立 HTML 文件名');
    save(dir,out,render(data));
  }else assert(!args.length,help);
  console.log(pretty({state:data.state,...data.summary}));
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{main(process.argv.slice(2));}catch(e){console.error('STOP:',e.message);process.exitCode=1;}
}

