// Радиусы заданы относительно среднего радиуса тела. Форма и кратеры
// иллюстративные, карты альбедо загружаются отдельно. Оси Y вверх, X к планете.
(function(){
  'use strict';
  const features=['','moon','ganymede','callisto','rhea','iapetus','phobos','deimos','hyperion',
    'io','europa','enceladus','titan','tethys','dione','ariel','umbriel','titania','oberon','triton'];
  const surfaces=new Set(features.slice(1).filter(id=>!['phobos','deimos','hyperion','titan'].includes(id)));
  // Полуоси, амплитуда неровностей, количество и глубина кратеров.
  const shapes={
    moon:[1,1,1,.002,75,.012],ganymede:[1,1,1,.002,45,.011],
    callisto:[1,1,1,.003,105,.016],rhea:[1,.995,1,.004,88,.018],
    iapetus:[1.025,.965,1.016,.005,54,.022],
    phobos:[1.21,.84,1.01,.066,45,.045],deimos:[1.22,.84,.97,.072,27,.028],
    hyperion:[1.31,.76,.98,.088,179,.074]
  };
  function randomStream(seed) {
    return ()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
  }
  // Одна сетка на вариант детализации. Позиции и нормали вычисляются только
  // при первом приближении. Все экземпляры одного варианта разделяют буферы.
  function build(shape,seed,n,id) {
    const [sx,sy,sz,rough,count,depth]=shape;
    const random=randomStream(seed*27871+9);
    const pits=[];
    function pit(lon,y,angle,power) {
      const r=Math.sqrt(1-y*y);
      pits.push([r*Math.cos(lon),y,r*Math.sin(lon),1/(1-Math.cos(angle)),power]);
    }
    if(id==='phobos') pit(.16,-.08,.42,.168);
    if(id==='iapetus') pit(1.67,-.38,.49,.032);
    for(let i=0;i<count;i++) {
      const size=.034+random()**3*(id==='hyperion'?.195:.14);
      pit(random()*2*Math.PI,random()*2-1,size,depth*(.3+size*3.6));
    }
    const rows=n/2, step=2*Math.PI/n;
    const vertices=new Float32Array((rows+1)*n*6);
    const indices=new Uint16Array(rows*n*6);
    let at=0;
    for(let j=0;j<=rows;j++) {
      const y=-Math.cos(j*step), r=Math.sin(j*step);
      for(let i=0;i<n;i++) {
        const x=r*Math.cos(i*step),z=r*Math.sin(i*step);
        let h=1+rough*(.68*Math.sin(5*x+seed+2*y)*Math.cos(6*z-3*y)+
          .39*Math.sin(9*y+4*z)*Math.cos(9*x+seed)+.26*Math.sin(15*z+8*x+7*y)+
          .14*Math.cos(23*y+19*z+seed)*Math.sin(17*x+2*z));
        if(id==='iapetus') h+=.023*Math.exp(-Math.abs(y)*42)*(.8+.2*Math.cos(i*step*15));
        for(let k=0;k<pits.length;k++) {
          const p=pits[k], d=(1-x*p[0]-y*p[1]-z*p[2])*p[3];
          if(d<1.38) h+=p[4]*(d<.8?d*1.25-1:.23*Math.sin((d-.8)*5.41));
        }
        const idx=j*n+i, v=idx*6;
        vertices[v]=x*sx*h; vertices[v+1]=y*sy*h; vertices[v+2]=z*sz*h;
        if(j<rows) {
          const next=j*n+(i+1)%n;
          indices[at++]=idx;indices[at++]=idx+n;indices[at++]=next;
          indices[at++]=next;indices[at++]=idx+n;indices[at++]=next+n;
        }
      }
    }
    for(let i=0;i<at;i+=3) {
      const a=indices[i]*6,b=indices[i+1]*6,c=indices[i+2]*6;
      const ux=vertices[b]-vertices[a],uy=vertices[b+1]-vertices[a+1],uz=vertices[b+2]-vertices[a+2];
      const vx=vertices[c]-vertices[a],vy=vertices[c+1]-vertices[a+1],vz=vertices[c+2]-vertices[a+2];
      for(let k=i;k<i+3;k++) {
        const p=indices[k]*6;
        vertices[p+3]+=uy*vz-uz*vy;vertices[p+4]+=uz*vx-ux*vz;vertices[p+5]+=ux*vy-uy*vx;
      }
    }
    for(let v=0;v<vertices.length;v+=6) {
      const mag=Math.hypot(vertices[v+3],vertices[v+4],vertices[v+5]);
      if(v<6*n || v>=6*n*rows || mag<1e-10) {
        vertices[v+3]=vertices[v+5]=0; vertices[v+4]=Math.sign(vertices[v+1]);
      } else for(let j=3;j<6;j++) vertices[v+j]/=mag;
    }
    return {vertices,indices};
  }
  function prepare(b,mobile,quality) {
    b.feature=Math.max(0,features.indexOf(b.id));
    b.mesh=null;
    const shape=shapes[b.id];
    if(!shape || !b.visible || b.px<(mobile?8:4)) return;
    const n=b.px<22?32:mobile?(b.px>65?80:48):b.px>75 && quality!=='light'?160:96;
    if(b.geometry?.n!==n) b.geometry={n,...build(shape,b.feature,n,b.id)};
    b.mesh=b.geometry;
  }
  window.BHSolarMoons={prepare,surfaces,build,randomStream};
})();
