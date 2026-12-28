// R5 path sampler and triangle clipping, extracted without engine or map imports.
// Route coordinates and lengths are in metres. The input arrays are never edited.
export function pavingTool({path,gates,nearest,feet,exits}){
  if(!path?.length || !gates?.length || typeof nearest!=='function' || !Array.isArray(feet) || !Array.isArray(exits))throw Error('incomplete route');
  for(const [i,p] of path.entries())if(![p.s,p.tx,p.tz,p.x,p.z].every(Number.isFinite)||(i&&p.s<=path[i-1].s))throw Error('invalid path sample '+i);
  for(const [i,g] of gates.entries()){
    if(g.i!==i||!Number.isInteger(g.pathIndex)||!path[g.pathIndex]||![g.s,g.x,g.z,feet[i],exits[i]].every(Number.isFinite)||
       feet[i]<=0||exits[i]<=0||g.s-feet[i]<path[0].s||g.s+exits[i]>path.at(-1).s)throw Error('gate out of route '+i);
  }
  const mix=(a,b,t)=>a+(b-a)*t;
  const lerp=(a,b,t)=>[mix(a[0],b[0],t),mix(a[1],b[1],t)];
  const cross=([x,z],[u,v],[s,t])=>(u-x)*(t-z)-(v-z)*(s-x);
  const edgeLen=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);

  function inPaving(x,z,margin=0){
    const {s,d}=nearest(x,z);
    return d<2.18+margin&&gates.some(g=>s>=g.s-feet[g.i]-margin&&s<=g.s+exits[g.i]+margin);
  }

  function clip(poly,field){
    let out=[],a=poly.at(-1),fa=field(a);
    for(const b of poly){
      const fb=field(b);
      if((fa>=0)!==(fb>=0)){
        // The inside vertex is emitted once. Avoid duplicates at a triangle corner.
        const q=lerp(a,b,fa/(fa-fb));
        if(edgeLen(q,fa>=0?a:b)>1e-6)out.push(q);
      }
      if(fb>=0)out.push(b);
      a=b;fa=fb;
    }
    return out;
  }
  function rail(g,s){
    const d=g.s+s;
    let i=Math.min(g.pathIndex,path.length-2);
    while(path[i].s>d)i--;
    while(i<path.length-2&&path[i+1].s<d)i++;
    const a=path[i],b=path[i+1],t=(d-a.s)/(b.s-a.s);
    const x=mix(a.x,b.x,t),z=mix(a.z,b.z,t),tx=mix(a.tx,b.tx,t),tz=mix(a.tz,b.tz,t);
    return lateral=>[x-tz*lateral,z+tx*lateral];
  }

  // Restrict the small clipping search to the triangles around each crossing.
  function bedFaces(m,g){
    const radius=Math.max(feet[g.i],exits[g.i])+5;
    const rows=new Map();
    for(let i=0;i<m.idx.length;i+=3){
      const tri=[];
      for(let k=i;k<i+3;k++){
        const j=3*m.idx[k];tri.push([m.p[j],m.p[j+2],m.p[j+1]]);
      }
      const [a,b,c]=tri,det=cross(a,b,c);
      if(Math.abs(det)<1e-9)continue;
      // Index every intersected XZ cell. A Set below prevents duplicate tiles on cell boundaries.
      const face={tri,det};
      const lo=(i,v)=>Math.floor(Math.max(v-radius,Math.min(a[i],b[i],c[i])));
      const hi=(i,v)=>Math.floor(Math.min(v+radius,Math.max(a[i],b[i],c[i])));
      const x1=hi(0,g.x),z1=hi(1,g.z);
      for(let x=lo(0,g.x);x<=x1;x++)
      for(let z=lo(1,g.z);z<=z1;z++){
        const cell=x+','+z;
        if(!rows.has(cell))rows.set(cell,[]);
        rows.get(cell).push(face);
      }
    }
    return rows;
  }
  function place(ring,g,faces,light,baseLift,write){
    const {p,wall,idx,log}=write;
    const x=ring.map(v=>v[0]),z=ring.map(v=>v[1]);
    const edges=ring.map((a,i)=>{
      const b=ring[(i+1)%ring.length],l=edgeLen(a,b);
      return v=>-cross(a,b,v)/l;
    });
    const center=[x.reduce((v,k)=>v+k,0)/x.length,z.reduce((v,k)=>v+k,0)/z.length];
    const start=idx.length,local=new Set();
    for(let u=Math.floor(Math.min(...x));u<=Math.floor(Math.max(...x));u++)
    for(let v=Math.floor(Math.min(...z));v<=Math.floor(Math.max(...z));v++)
    for(const face of faces.get(u+','+v)||[])local.add(face);
    for(const {tri,det} of local){
      const [a,b,c]=tri;
      let poly=ring;
      for(let j=0;j<3&&poly.length>=3;j++)poly=clip(poly,q=>cross(tri[j],tri[(j+1)%3],q)/det);
      if(poly.length<3)continue;
      const point=q=>{
        const y=a[2]+(b[2]-a[2])*cross(a,q,c)/det+(c[2]-a[2])*cross(a,b,q)/det;
        const border=Math.min(...edges.map(fn=>fn(q)));
        const bevel=Math.max(0,1-border/.052);
        const at=p.length/3;
        wall(q[0],y+baseLift-.011*bevel,q[1],q[0]-center[0],q[1]-center[1],light,-2-bevel);
        return {q,y,at,border};
      };
      const rim=poly.map(point);
      const mid=point([0,1].map(j=>poly.reduce((s,q)=>s+q[j],0)/poly.length));
      for(let i=0;i<rim.length;i++){
        const A=rim[i],B=rim[(i+1)%rim.length];
        if(Math.abs(cross(mid.q,A.q,B.q))<1e-9)continue;
        idx.push(mid.at,A.at,B.at);
        // Only contour edges receive skirts. Interior cuts are watertight.
        if(A.border<1e-5&&B.border<1e-5&&edges.some(fn=>fn(lerp(A.q,B.q,.5))<1e-5)){
          const id=p.length/3;
          for(const {q,y} of [A,B])wall(q[0],y-.024,q[1],0,0,light*.35,-3);
          idx.push(A.at,id,B.at,B.at,id,id+1);
        }
      }
    }
    if(log&&idx.length>start){
      const ds=ring.map(([x,z])=>nearest(x,z).s-g.s);
      log.push({gate:g.i,ring,start,end:idx.length,range:[Math.min(...ds),Math.max(...ds)]});
    }
  }

  function layApproaches(K,m,write){
    if(!m.p.length||m.p.length%3||!m.idx.length||m.idx.length%3)throw Error('invalid support mesh');
    for(const i of m.idx)if(!Number.isInteger(i)||i<0||i*3>=m.p.length)throw Error('invalid support index');
    for(const v of m.p)if(!Number.isFinite(v))throw Error('invalid support vertex');
    for(const g of gates){
      const rand=K.dice(27911+g.i*3997),faces=bedFaces(m,g);
      const foot=feet[g.i],end=exits[g.i];
      let row=0;
      for(let s=-foot;s<end-.25;row++){
        let stop=s+.65+.25*rand();
        if(stop>end-.38)stop=end;
        const a=rail(g,s+.022),b=rail(g,stop-.022);
        const wear=K.smooth(.48,1,-s/foot)+K.smooth(.4,1,s/end)*.78;
        const width=1.58+.26*Math.sin(.53*s+g.i*1.2)-.36*wear;
        const start=-width+.24*rand(),finish=width-.19*rand();
        const count=wear>.42?2:2+(row%2);
        const cuts=Array.from({length:count+1},(_,i)=>mix(start,finish,i/count)+(i&&i<count?(rand()-.5)*.37:0));
        for(let j=0;j<count;j++){
          const edge=j===0||j===count-1;
          const damaged=rand();
          if(edge&&damaged<.19+.44*wear&&!(j===row%count&&count===2))continue;
          const lo=cuts[j]+.013+rand()*.023,hi=cuts[j+1]-.014-rand()*.019;
          const q=[a(lo),a(hi),b(hi),b(lo)];
          const ring=[];
          for(let n=0;n<4;n++){
            const notch=rand()**3*(edge ? .29 : .24);
            ring.push(lerp(q[n],q[(n+3)%4],.026+notch),lerp(q[n],q[(n+1)%4],.025+.65*notch+.098*rand()));
          }
          if(ring.some(([x,z])=>{const v=m.support(x,z);return !v?.walk||!Number.isFinite(v.h)||v.h<.095}))continue;
          const light=.73+.32*rand()-.12*wear;
          const lift=.024+.013*rand();
          // Split a few slabs along an oblique fracture, leaving part of the outer row missing.
          if(rand()<.22){
            const A=lerp(q[0],q[1],.27+.48*rand()),B=lerp(q[3],q[2],.15+.7*rand()),l=edgeLen(A,B);
            for(const f of [-1,1]){
              if(f===1&&edge&&rand()<.55)continue;
              const part=clip(ring,t=>f*cross(A,B,t)/l-.018);
              if(part.length>=3)place(part,g,faces,light*(1+f*.072),lift+.004*f,write);
            }
          }else place(ring,g,faces,light,lift,write);
        }
        s=stop;
      }
    }
  }

  return {inPaving,layApproaches};
}
