// Optional adapter for an existing, trusted R5 loopback viewer. Never starts or edits the server.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {loadBrief,loadFrames,inspect,pngInfo} from './workflow.mjs';
import {checkFrame,sameView,keyOf,digest} from './probes.mjs';
const help='node capture-r5.mjs DIR before|control|after BUILD [trusted-snapshot-view-folder]';
const req=createRequire(import.meta.url);
async function run([dir,role,build,snapshot,...rest]){
  if(dir==='--help'){console.log(help);return;}
  assert(dir&&['before','after','control'].includes(role)&&build?.trim()&&!rest.length,help);
  assert(role!=='control'||!snapshot,'M2 用现成 base 入口');
  const brief=loadBrief(dir),{width,height}=brief.camera;
  assert(width>740,'此适配器按桌面验收页的 44px 工具栏取景');
  if(role==='before')assert.equal(build,brief.baseline,'源帧版本必须与基线相同');
  const base=role==='before'?null:loadFrames(dir,'before',brief);
  if(role==='after'){
    assert.equal(inspect(dir).state,'selected','需先登记选图和批准范围');
    assert.notEqual(build,base.build);
  }
  const out=path.join(dir,role);
  assert(!fs.existsSync(out),'输出已存在，请改用新的工作目录');
  const snap=snapshot?fs.realpathSync(snapshot):null;
  const {chromium}=req(process.env.SCENE_PLAYWRIGHT||'playwright');
  const origin='http://127.0.0.1:8986';
  const b=await chromium.launch({executablePath:process.env.SCENE_BROWSER||undefined,
    args:['--enable-webgl','--enable-gpu']});
  const frames=[],images=[],errors=[],loaded={};
  try{
    const page=await b.newPage({viewport:{width,height:height+44},deviceScaleFactor:1,serviceWorkers:'block'});
    page.on('pageerror',e=>errors.push(String(e)));
    page.on('console',e=>{if(e.type()==='error')errors.push(e.text());});
    page.on('response',r=>{if(r.status()>=400)errors.push(r.url());});
    page.on('requestfailed',r=>errors.push(r.url()));
    await page.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url()),p=url.pathname;
      if(req.method()!=='GET'||url.origin!==origin||!/^\/(?:favicon\.ico|(?:view|base)\/[\w./-]+)?$/.test(p)||p.includes('..')){
        errors.push('unexpected request '+p);return route.abort();
      }
      try{
        if(snap&&p.startsWith('/view/')&&p!=='/view/poses.js'){
          const f=fs.realpathSync(path.join(snap,p.slice(6)));
          assert(f.startsWith(snap+path.sep),'快照路径越界');
          const body=fs.readFileSync(f);
          loaded[p]=digest(body);
          return await route.fulfill({body,contentType:p.endsWith('.js')?'text/javascript':p.endsWith('.png')?'image/png':'image/webp'});
        }
        const res=await route.fetch({maxRedirects:0});
        assert(res.ok(),'HTTP '+res.status()+' '+p);
        if(p!=='/favicon.ico')loaded[p]=digest(await res.body());
        await route.fulfill({response:res});
      }catch(e){errors.push(e.message);await route.abort();}
    });
    await page.goto(origin+'/?freeze'+(role==='control'?'&base':''),{waitUntil:'load',timeout:20000});
    await page.waitForFunction(()=>window.__ENV?.frame>3,null,{timeout:15000});
    for(const [p,sha] of Object.entries(brief.pins?.[role]||{}))assert.equal(loaded[p],sha,'实际加载的文件与指定版本不符 '+p);
    for(const point of brief.points){
      const at=point.at;
      await page.selectOption('#point',String(at),{timeout:3000});
      for(const zoom of brief.zoom){
        await page.locator('#zoom').evaluate((e,k)=>{e.value=k;e.dispatchEvent(new Event('input'));},zoom);
        await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r()))));
        const f=await page.evaluate(({at,zoom,focus})=>{
          const env=window.__ENV,c=env.inspect.camera;
          const [x,,z]=focus,params=new URLSearchParams(location.search);
          return {at,zoom,focus,eye:c.position.toArray(),view:c.matrixWorldInverse.toArray(),
            aspect:c.aspect,near:c.near,far:c.far,fov:c.fov,height:env.heightAt(x,z),foot:env.project(focus),
            gl:env.inspect.renderer.getContext().getError(),time:env.inspect.fixedTime,pan:Number(params.get('pan')),
            tri:env.triCount,calls:env.drawCalls};
        },{at,zoom,focus:point.focus});
        checkFrame(f,brief.camera);
        if(base)sameView(base.map.get(keyOf(f)),f);
        const bytes=await page.locator('canvas').screenshot({type:'png'}),info=pngInfo(bytes);
        assert(info.width===width&&info.height===height,'canvas 实际尺寸与标定不一致');
        frames.push({...f,sha256:info.sha256});
        images.push({name:at+'-'+zoom+'.png',bytes});
      }
    }
    assert.deepEqual(errors,[]);
  }catch(e){throw Error([e.message,...errors].join('\n'));}
  finally{await b.close();}
  fs.mkdirSync(out);
  for(const {name,bytes} of images)fs.writeFileSync(path.join(out,name),bytes,{flag:'wx'});
  const report={version:1,scene:brief.scene,build,mode:snap?'snapshot':role==='control'?'base':'live',loaded,frames};
  fs.writeFileSync(path.join(out,'frames.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});
  console.log(JSON.stringify({role,build,frames:loadFrames(dir,role,brief).map.size,errors}));
}
run(process.argv.slice(2)).catch(e=>{console.error('STOP:',e.message);process.exitCode=1;});

