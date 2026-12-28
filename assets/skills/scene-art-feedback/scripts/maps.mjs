// Derived from R5 r8/mineral.cjs and light.mjs. Raw RGB only. No renderer or disk access.
// Keep the sample spacing, height encoding and axis orientation together. Coordinates in metres.
const N=1024;
function result(data){return {data,width:N,height:N,channels:3}}
export function mineralMap(){
  const im=new Uint8Array(N*N*3);
  function hash(i,j,k){
   let v=Math.imul(i+0x84f7,67284941)^Math.imul(j,3395411)^Math.imul(k,-1940947393);
   v=Math.imul(v^(v>>>16),0x7feb352d);v=Math.imul(v^(v>>>15),0x846ca68b);
   return ((v^(v>>>16))>>>0)*2.3283064365386963e-10;
  }
  const mod=(i,n)=>(i%n+n)%n;
  const mix=(a,b,k)=>a+(b-a)*k,clamp=v=>Math.min(1,Math.max(0,v)),q=v=>v*v*(3-2*v);
  function noise(x,y,w,h=w,k=1){
   const X=x*w,Y=y*h,i=Math.floor(X),j=Math.floor(Y),u=q(X-i),v=q(Y-j);
   const a=mod(i,w),b=mod(j,h),c=mod(i+1,w),d=mod(j+1,h);
   return mix(mix(hash(a,b,k),hash(c,b,k),u),mix(hash(a,d,k),hash(c,d,k),u),v)-.5;
  }
  function joints(u,v,w,h,k){
   const x=u*w,y=v*h,ix=Math.floor(x),iy=Math.floor(y);
   let a=99,b=99,c=0,t=0,neg=0;
   for(let j=iy-1;j<=iy+1;j++)for(let i=ix-1;i<=ix+1;i++){
    const U=mod(i,w),V=mod(j,h),key=hash(U,V,k+2);
    const dx=x-i-.09-.82*hash(U,V,k),dy=y-j-.1-.8*hash(U,V,k+1);
    const sq=dx*dx+dy*dy;
    if(sq<a){b=a;a=sq;c=key;t=.46*dx-.75*dy;neg=hash(U,V,k+3)}
    else if(sq<b)b=sq;
   }
   const d=(b-a)/(Math.sqrt(a)+Math.sqrt(b)+.0001);
   return {d,t,c,neg};
  }
  const byte=x=>Math.round(clamp(x)*255);
  for(let j=0;j<N;j++)for(let i=0;i<N;i++){
   const x=i/N,y=j/N,mid=noise(x,y,21,25,2),small=noise(x,y,114,126,4);
   const dust=noise(x,y,243,209,60)*.37+noise(x,y,512,512,9)*.35+.28*(hash(i,j,19)-.5);
   const warp=(u,v,k)=>noise(u,v,6,8,k)*.034+noise(u,v,19,17,k)*.015+noise(u,v,51,43,k)*.0057+noise(u,v,132,107,k)*.0019;
   const u=x+warp(x,y,17)+.0038*dust,v=y+warp(x,y,27)+.0038*small;
   const a=joints(u,v,9,13,78),b=joints(u,v,24,25,42);
   const scale=noise(x,y,7,9,49)+.75*mid+.65*dust;
   const split=(r,fade,w)=>{
     const deep=1-q(clamp(r.d/(.015*w+.028*w*r.neg)));
     const bevel=1-q(clamp(Math.abs(r.d-.045*w)/(.045*w)));
     const light=clamp(.5+2*r.t+.54*small);
     return fade*(-.485*deep+.41*bevel*light-.064*(1-q(clamp(r.d*8))));
   };
   const stress=split(a,q(clamp(.69+scale*1.47)),1)+split(b,q(clamp(.18-scale*1.43)),1.4)*.66;
   const shear=noise(u+v,v,15,14,84)*.3+noise(u-v,v,48,31,63)*.27+noise(u,v,121,108,55)*.18;
   const faults=noise(u+v,v,32,138,5)*.15+noise(u+v,v,9,47,57)*.17;
   const density=.51+shear+.25*mid+.13*small+.25*dust+.12*(b.c-.5)+.12*(a.c-.5)+.31*faults;
   const t=(j*N+i)*3;
   im[t]=byte(density);im[t+1]=byte(.5+stress);
   im[t+2]=byte(.53+faults*1.65+.43*dust+.27*small+.2*mid+.24*(a.neg-.5));
  }

  return result(im);
}

function checkMesh({position:p,index:ix,relative:h},soil){
  if(!p?.length || p.length%3 || !ix?.length || ix.length%3 || (soil&&h?.length!==p.length/3))throw Error('mesh dimensions');
  for(const v of p)if(!Number.isFinite(v))throw Error('mesh coordinate');
  for(const i of ix)if(!Number.isInteger(i)||i<0||3*i>=p.length)throw Error('mesh index');
  if(soil)for(const v of h)if(!Number.isFinite(v))throw Error('relative water height');
}
// X,Z [-50,50] m; Y encoded as saturate((Y+10)/32). One floor per XZ. All meshes in the same frame.
export function reliefMap({ground,rocks,isPaving}){
  checkMesh(ground,true);checkMesh(rocks,false);
  if(typeof isPaving!=='function')throw Error('supply a paving selector or () => false');
  const step=100/N,tex=new Uint8Array(N*N*3),buffer=()=>new Float32Array(N*N);
  const top=buffer().fill(-16),land=buffer().fill(-16),river=buffer(),road=buffer();
  const clamp=x=>Math.max(0,Math.min(1,x));
  function fill(p,ix,soil){
   for(let i=0;i<ix.length;i+=3){
     const a=ix[i],b=ix[i+1],c=ix[i+2];
     const x0=(p[a*3]+50)/step-.5,y0=(50-p[a*3+2])/step-.5;
     const x1=(p[b*3]+50)/step-.5,y1=(50-p[b*3+2])/step-.5;
     const x2=(p[c*3]+50)/step-.5,y2=(50-p[c*3+2])/step-.5;
     const det=(x1-x0)*(y2-y0)-(x2-x0)*(y1-y0);
     if(Math.abs(det)<1e-8)continue;
     const right=Math.min(N-1,Math.max(x0,x1,x2)),bottom=Math.min(N-1,Math.max(y0,y1,y2));
     const tile=!soil&&isPaving(a);
     for(let y=Math.max(0,Math.ceil(Math.min(y0,y1,y2)));y<=bottom;y++)
     for(let x=Math.max(0,Math.ceil(Math.min(x0,x1,x2)));x<=right;x++){
       const u=((x-x0)*(y2-y0)-(y-y0)*(x2-x0))/det,v=((x1-x0)*(y-y0)-(y1-y0)*(x-x0))/det,w=1-u-v;
       if(Math.min(u,v,w)<-1e-7)continue;
       const k=y*N+x,z=p[3*a+1]*w+p[3*b+1]*u+p[3*c+1]*v;
       if(soil){
          land[k]=z;
          const h=ground.relative[a]*w+ground.relative[b]*u+ground.relative[c]*v;
          river[k]=clamp(-h*15);
       }
       if(tile)road[k]=1;
       else top[k]=Math.max(top[k],z);
     }
   }
  }
  fill(ground.position,ground.index,true);
  fill(rocks.position,rocks.index,false);
  function blur(array,n){
   const h=buffer(),result=buffer();
   for(let j=0;j<N;j++){
    let t=0;for(let i=-n;i<N;i++){
      if(i+n<N)t+=array[j*N+i+n];if(i>n)t-=array[j*N+i-n-1];
      if(i>=0)h[j*N+i]=t/(2*n+1);
    }
   }
   for(let i=0;i<N;i++){
    let t=0;for(let j=-n;j<N;j++){
      if(j+n<N)t+=h[(j+n)*N+i];if(j>n)t-=h[(j-n-1)*N+i];
      if(j>=0)result[j*N+i]=t/(2*n+1);
    }
   }
   return result;
  }
  const near=blur(blur(river,5),7),far=blur(blur(river,23),25),pave=blur(road,1);
  const dirs=Array.from({length:10},(_,i)=>[2,5,10,19,32,54].map(d=>[d,Math.round(Math.cos(.62831853*i)*d)+Math.round(Math.sin(.62831853*i)*d)*N]));
  for(let j=0;j<N;j++)for(let i=0;i<N;i++){
   const k=j*N+i,s=land[k];let shadow=0;
   if(s>-10){
    for(const dir of dirs){
      let occ=0;
      for(const [d,dk] of dir){
        if(k+dk<0||k+dk>=top.length||Math.abs(i-(k+dk)%N)>d)continue;
        occ=Math.max(occ,clamp((top[k+dk]-s-.052)/(d*step)-.15)*(1-.009*d));
      }
      shadow+=occ/dirs.length;
    }
   }
   tex[k*3]=Math.round(255*clamp((top[k]+10)/32));
   tex[k*3+1]=Math.round(255*clamp(near[k]*.96+far[k]*1.31));
   tex[k*3+2]=Math.round(255*clamp(1-1.14*shadow-.42*pave[k]));
  }

  return result(tex);
}
