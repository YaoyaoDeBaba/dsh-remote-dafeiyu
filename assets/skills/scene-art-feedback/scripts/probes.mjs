// Side-effect free. Uses the host's own land query and Three's column-major view matrix.
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';

export const digest = bytes => createHash('sha256').update(bytes).digest('hex').toUpperCase();
export const keyOf = f => f.at + '@' + f.zoom;
const close = (a,b,label) => assert(Number.isFinite(a) && Number.isFinite(b) && Math.abs(a-b)<1e-6, label);
function vec(a,n,label){
  assert(Array.isArray(a) && a.length===n && a.every(Number.isFinite), label);
}
export function checkFrame(f,camera){
  assert(Number.isSafeInteger(f.at) && f.at>=0 && Number.isFinite(f.zoom) && f.zoom>0, '机位或缩放无效');
  const name=keyOf(f);
  const {pitch,fovY,distance,width,height,near,far}=camera;
  for(const v of [pitch,fovY,distance,width,height,near,far]) assert(Number.isFinite(v),'缺少机位标定');
  assert(pitch>=0 && pitch<90 && fovY>0 && fovY<180 && distance>0 && near>0 && far>near &&
    Number.isSafeInteger(width) && Number.isSafeInteger(height) && width>0 && height>0, '机位标定超界');
  assert(f.gl===0 && f.time===0 && f.pan===0, name+' 需零错误、冻结、零平移');
  vec(f.view,16,name+' 视图矩阵');
  vec(f.eye,3,name+' 相机位置');
  vec(f.focus,3,name+' 落脚锚点');
  vec(f.foot,3,name+' 回投');
  const rad=pitch*Math.PI/180, s=Math.sin(rad), c=Math.cos(rad);
  const [x,y,z]=f.eye;
  const target=[x,y-distance*Math.tan(rad),z-distance];
  target.forEach((v,i)=>close(v,f.focus[i],name+' 锚点或退距偏差'));
  // +Y up, looking down toward -Z. Only X translations and focal zoom in the viewer.
  const expected=[1,0,0,0, 0,c,s,0, 0,-s,c,0, -x,-c*y+s*z,-s*y-c*z,1];
  expected.forEach((v,i)=>close(v,f.view[i],name+' 方向或视图发生变化 ['+i+']'));
  close(f.height,f.focus[1],name+' 地表高度');
  close(f.near,near,name+' 近裁面'); close(f.far,far,name+' 远裁面');
  close(f.aspect,width/height,name+' 宽高比');
  close(f.fov,360/Math.PI*Math.atan(Math.tan(fovY*Math.PI/360)*100/f.zoom),name+' 垂直视场');
  close(f.foot[0],0,name+' 落脚 X');close(f.foot[1],0,name+' 落脚 Y');
  const depth=distance/c;
  assert(depth>near&&depth<far,name+' 锚点被裁剪');
  close(f.foot[2],(far+near-2*far*near/depth)/(far-near),name+' 落脚深度');
}

export function sameView(a,b){
  assert.equal(keyOf(a),keyOf(b),'机位编号/缩放不匹配');
  for(const k of ['view','eye','focus','foot']){
    vec(a[k],k==='view'?16:3,k);vec(b[k],a[k].length,k);
    a[k].forEach((v,i)=>close(v,b[k][i],keyOf(a)+' 前后 '+k+' 不一致'));
  }
  for(const k of ['fov','near','far','height','aspect','time','pan']) close(a[k],b[k],keyOf(a)+' 前后 '+k+' 不一致');
}

// Same stream order as R5 r8/continuity.mjs. Units are metres, grid points are cell centres.
export function surfaceDigest(support,{x0,z0,step,cols,rows,outside=()=>false}){
  assert([x0,z0,step].every(Number.isFinite) && step>0 && [rows,cols].every(x=>Number.isSafeInteger(x)&&x>0),'地表采样范围无效');
  const h=createHash('sha256');let walkable=0,voidSamples=0;
  for(let j=0;j<rows;j++)for(let i=0;i<cols;i++){
    const q=support(x0+i*step+step/2,z0+j*step+step/2);
    const empty=q && q.walk===false && outside(q);
    if(empty)voidSamples++;
    assert(q && [q.y,q.ny,q.h,q.kind].every(Number.isFinite) &&
      (empty ? q.nx===undefined && q.nz===undefined : [q.nx,q.nz].every(Number.isFinite)) &&
      [0,1,true,false].includes(q.walk),'地表缺少高度/法线/相对水高/地类/可走值 '+i+','+j);
    h.update(JSON.stringify([q.y,q.nx,q.ny,q.nz,q.h,q.kind,q.walk]));
    if(q.walk)walkable++;
  }
  return {samples:cols*rows,walkable,voidSamples,sha256:h.digest('hex').toUpperCase()};
}

// Read the same GL region with and without the effect at t0 and t1. Subtract the moving background.
export function effectPixels(bg0,on0,bg1,on1,threshold=6){
  assert(bg0?.length>0 && bg0.length%4===0 && [bg0,on0,bg1,on1].every(a=>a instanceof Uint8Array&&a.length===bg0.length),'需要等长的 RGBA8 读回');
  assert(Number.isFinite(threshold)&&threshold>=0,'阈值无效');
  let t0=0,t1=0,animated=0;
  for(let j=0;j<bg0.length;j+=4){
    let m=0,n=0,d=0;
    for(let c=j;c<j+3;c++){
      const x=on0[c]-bg0[c],y=on1[c]-bg1[c];
      m=Math.max(m,Math.abs(x));n=Math.max(n,Math.abs(y));d=Math.max(d,Math.abs(x-y));
    }
    if(m>threshold)t0++;if(n>threshold)t1++;if(d>threshold)animated++;
  }
  return {t0,t1,animated};
}

