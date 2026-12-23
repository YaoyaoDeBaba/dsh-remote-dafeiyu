import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {requireThat, paired, inspect} from './geometry.mjs';
import {trace} from './trace.mjs';
import {readJSON, digest, doctor, replay} from './archive.mjs';

const skill=fileURLToPath(new URL('../',import.meta.url));
const root=path.resolve(skill,'../../..');
const asset=name=>path.join(skill,'assets',name);
const catalog=()=>readJSON(path.join(skill,'references/files.json'));
const print=o=>console.log(JSON.stringify(o,null,2));
const usage=[
 'node .dsh/skills/mainline-scene-design/scripts/scene.mjs doctor [编号 ...]',
 '  init _临时/新目录',
 '  plan 草图.json [--map 地图.json --nav 导航.json] [--out _临时/新目录]',
 '  case [--out _临时/新目录]',
 '  trace 轨迹.json [--scale 每米像素数]',
 '默认只读。plan / case 的 --out 保存诊断图和报告。只允许 _临时 下全新一级子目录。'
].join('\n');

function output(request,files) {
  const tmp=path.join(root,'_临时'),dest=path.resolve(request),name=path.basename(dest);
  requireThat(path.dirname(dest)===tmp && /^[\p{L}\p{N}_-][\p{L}\p{N} _.-]{0,79}$/u.test(name) &&
    !/[. ]$/.test(name) && !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name) &&
    !request.split(/[\\/]/).includes('..'),'只允许 _临时 下新建一级普通目录');
  requireThat(fs.lstatSync(tmp).isDirectory() && fs.realpathSync(tmp)===path.join(fs.realpathSync(root),'_临时'),'_临时 必须是真实项目目录');
  requireThat(!fs.existsSync(dest),'输出目录已存在，换一个新名称 '+dest);
  fs.mkdirSync(dest);
  const out=[];
  for(const [key,data] of Object.entries(files)) {
    const file=path.join(dest,key);
    fs.writeFileSync(file,data,{flag:'wx'});
    const hash=digest(fs.readFileSync(file));
    requireThat(hash===digest(data),'输出读回不符 '+key);
    out.push({file,sha256:hash});
  }
  return out;
}

function options(args,names) {
  const o=Object.create(null);
  for(let j=0;j<args.length;j+=2){
    const k=args[j],v=args[j+1];
    requireThat(names.includes(k) && v && !v.startsWith('--') && !(k in o),'参数错误 '+k+'\n'+usage);
    o[k]=v;
  }
  return o;
}

function publish(result,mode,out,source) {
  const {s,audit,proofs,run}=result;
  const report={schema:'scene-diagnostic/1',id:s.id,title:s.title,mode,source,
    ...audit.summary,proofs,trace:run?.summary};
  if(out){
    const json=JSON.stringify({s,report,layers:audit.layers,route:run?.route}).replaceAll('<','\\u003c');
    const template=fs.readFileSync(asset('report.html'),'utf8');
    requireThat(template.split('@@SCENE@@').length===2,'诊断图模板损坏');
    const html=template.replace('@@SCENE@@',()=>json);
    const files={'index.html':html,'report.json':JSON.stringify(report,null,2)+'\n'};
    if(proofs) files['sketch.json']=JSON.stringify(s,null,2)+'\n';
    report.saved=output(out,files);
  }
  const {sites,trace:log,...brief}=report;
  print({...brief,anchors:sites.length,slots:sites.reduce((n,p)=>n+p.slots,0),
    combat:log?{auto:log.autoOrders,alerted:log.alerted,paid:log.paid,remaining:log.mobsLeft,complete:log.complete}:undefined});
  if(report.issues.length) process.exitCode=2;
}

async function main([cmd,...args]) {
  if(!cmd||cmd==='--help'||cmd==='help') return console.log(usage);
  if(cmd==='doctor'){
    const d=doctor(root,catalog(),args);print(d);
    if(d.bad.length) process.exitCode=2;
    return;
  }
  if(cmd==='init'){
    requireThat(args.length===1,usage);
    return print(output(args[0],{'plan.json':fs.readFileSync(asset('plan.json')),'brief.md':fs.readFileSync(asset('brief.md'))}));
  }
  if(cmd==='trace'){
    const [file,...rest]=args,opts=options(rest,['--scale']);requireThat(file,usage);
    return print(trace(readJSON(file),Number(opts['--scale']??100)).summary);
  }
  if(cmd==='case'){
    const opts=options(args,['--out']),index=catalog();
    return publish(await replay(root,index),'R3 × M5b · 存档复算',opts['--out'],
      {r3:index.r3.sha256,m5:index.m5.sha256,start:index.start.sha256});
  }
  if(cmd==='plan'){
    const [file,...rest]=args,opts=options(rest,['--out','--map','--nav']);
    const map=opts['--map'],nav=opts['--nav'];
    requireThat(file&&!!map===!!nav,'plan 需要草图，正式地图和导航必须成对输入\n'+usage);
    const s=readJSON(file),grid=map?paired(s,readJSON(map),readJSON(nav)):undefined;
    const source=Object.fromEntries([['plan',file],['map',map],['nav',nav]].filter(([,f])=>f)
      .map(([key,f])=>[key,digest(fs.readFileSync(f))]));
    return publish({s,audit:inspect(s,grid?.types)},map?'地图与位图 · 规划点位':'规划草图 · 近似地表',opts['--out'],source);
  }
  throw new Error(usage);
}

try { await main(process.argv.slice(2)) }
catch(e) { console.error('场景复核失败 · '+e.message);process.exitCode=1 }
