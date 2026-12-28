// Главный пояс. Одна и та же детерминированная популяция при переключении
// качества. Дальние точки и экземпляры каменных тел используют общие орбиты.
(function(){
  'use strict';
  const TAU=2*Math.PI, rad=TAU/360, kmPerAU=149597870.7;
  const {randomStream,build}=window.BHSolarMoons;
  const counts={light:2100,medium:4200,heavy:7200};
  const phoneCounts={light:1100,medium:1600,heavy:2200};
  const count=(quality,mobile)=>(mobile?phoneCounts:counts)[quality]||2100;
  // Главные резонансы с Юпитером. Провалы в распределении больших полуосей.
  const gaps=[[3,1,.032],[5,2,.022],[7,3,.016],[2,1,.026]].map(
    ([p,q,width])=>[5.202887*Math.pow(q/p,2/3),width]);
  const compressed=a=>1.50+(a-2.06)*.365;
  const shapes=[
    [1.029,.948,1.023,.008,125,.025],[1.11,.86,1.04,.046,98,.044],
    [1.09,.91,1.01,.028,89,.03],[1.02,.985,.99,.022,49,.021]
  ];
  // Радиус км, вращение ч, a, e, наклон, узел, перицентр и условная начальная фаза.
  function named(basis) {
    return [
      ['ceres','Церера',469.7,9.074,2.768,.0758,10.59,80.3,73.6,95],
      ['vesta','Веста',262.7,5.342,2.361,.089,7.14,103.8,151.2,12],
      ['pallas','Паллада',256,7.813,2.772,.231,34.84,173.1,310.2,201],
      ['hygiea','Гигея',217,13.83,3.142,.112,3.84,283.2,312.4,319]
    ].map(([id,name,km,rotation,a,e,inc,node,arg,phase],i)=>({
      id,name,km,a,e,minor:true,type:13+i,phase:phase*rad,period:365.256*a**1.5,
      rotation:rotation/24,tilt:[.07,.47,.79,.69][i],orbit:compressed(a),
      size:[.016,.012,.011,.010][i],basis:basis(inc*rad,node*rad,arg*rad)
    }));
  }
  function prepareNamed(b,mobile,quality) {
    b.feature=20+b.type-13;
    b.mesh=null;
    if(!b.visible || b.px<5) return;
    const n=b.px<22?32:mobile?72:quality==='light'?96:144;
    if(b.geometry?.n!==n) b.geometry={n,...build(shapes[b.type-13],b.type*3,n,b.id)};
    b.mesh=b.geometry;
  }
  function create() {
    const rand=randomStream(21733);
    const rocks=Array.from({length:counts.heavy},(_,i)=>{
      let a;
      // Узкое семейство у маршрута камеры, остальные орбиты заполняют пояс.
      const family=i%6===0;
      do {
        a=family?2.667+(rand()-.5)*.084:2.08+rand()*1.20;
      } while(gaps.some(([center,w])=>Math.abs(center-a)<w));
      const inc=(rand()+rand()-1)*(family?.012:.29);
      const e=rand()**2*(family?.012:.17);
      const node=rand()*TAU;
      const size=rand()**3;
      const tilt=TAU*rand();
      return {a,e,phase:rand()*TAU,period:365.256*a**1.5,ct:Math.cos(tilt),st:Math.sin(tilt),
        cn:Math.cos(node),sn:Math.sin(node),ci:Math.cos(inc),si:Math.sin(inc),rot:(.095+rand()*.78)*(rand()<.25?-1:1),
        eq:Math.sqrt(1-e*e),km:.65+size*35,large:.00052+.00345*size,seed:rand(),shade:rand(),index:i};
    });
    let lastScale=-1;
    const tour={id:'belt',name:'Пояс астероидов',type:-1,p:[0,0,0],r:.01,angle:Math.PI};
    const meshGroups=Array.from({length:6},(_,i)=>({id:i,count:0,instances:new Float32Array(12*200)}));
    const dots=Array.from({length:3},()=>new Float32Array(counts.heavy*3));
    const colors=[[.71,.76,.87,.47],[.85,.75,.66,.58],[.99,.89,.73,.68]];
    const stats={total:0,dots:0,near:0,mid:0,groups:0};
    let active=0, lastDays=-Infinity, overview=null;
    function update(days,scale,activity) {
      const theta=TAU*(days%1591)/1591+activity*.017;
      const dist=window.BHSolarData.scaled(2.667,compressed(2.667),scale);
      tour.p=[dist*Math.cos(theta),.009*Math.sin(theta*4),dist*Math.sin(theta)];
      tour.angle=Math.PI-theta;
    }
    // При 1× за секунду камни смещаются на доли пикселя. Отдельно
    // обновляем орбиты, а положение камеры и вращение считаем каждый кадр.
    function positions(total,days,scale) {
      const resized=lastScale!==scale;
      if(!resized && total<=active && Math.abs(days-lastDays)<1/86400) return;
      const {scaled}=window.BHSolarData;
      for(let i=0;i<total;i++) {
        const b=rocks[i];
        if(resized || i>=active) {
          b.radius=scaled(b.km/kmPerAU,b.large,scale);
          b.axis=scaled(b.a,compressed(b.a),scale);
        }
        const M=b.phase+TAU*(days%b.period)/b.period;
        const E=M+b.e*Math.sin(M)*(1+b.e*Math.cos(M));
        const X=b.axis*(Math.cos(E)-b.e),Z=b.axis*b.eq*Math.sin(E);
        b.x=b.cn*X-b.sn*b.ci*Z;
        b.y=b.si*Z;
        b.z=b.sn*X+b.cn*b.ci*Z;
      }
      lastScale=scale;
      lastDays=days;
      active=total;
    }
    function render(frame,days,scale,enabled) {
      for(const group of meshGroups) group.count=0;
      stats.total=stats.dots=stats.near=stats.mid=stats.groups=0;
      const {matrix:m,lens,origin,distance,width,mobile,quality}=frame;
      if(!enabled) return;
      const total=count(quality,mobile);
      const focal=lens[0]*width*.5, inv=1/distance;
      // Не заслоняем спутники увеличенными камнями заднего плана.
      // При пролёте на узком экране компенсируем меньшую ширину кадра.
      const target=frame.focus;
      const close=target && target!==tour && !target.minor ?
        Math.max(0,Math.min(1,2-distance/(12*target.r))) : 0;
      const boost=target===tour ? Math.min(1.7,Math.max(1,615/width)) : 1-.83*close;
      const radiusScale=inv*(1+(boost-1)*scale);
      const nearby=[], sizes=[0,0,0];
      const showModels=scale>.01 && distance<4.2 && !frame.flat;
      stats.total=total;
      positions(total,days,scale);
      // На общем плане точки не меняются между обновлениями positions().
      // У пролётов и объёмных камней остаётся покадровая отрисовка.
      const canReuse=!target && !showModels && origin.every(v=>v===0);
      if(canReuse && overview && overview.days===lastDays && overview.scale===scale &&
         overview.total===total && overview.distance===distance &&
         lens.every((v,i)=>v===overview.lens[i]) && m.every((v,i)=>v===overview.matrix[i])) {
        frame.lines.push(...overview.lines);
        stats.dots=overview.dots;
        return;
      }
      overview=null;
      function addDot(b,x,y,z) {
        const k=b.shade<.52?0:b.shade<.89?1:2;
        const v=dots[k],j=sizes[k]++*3;
        v[j]=x;v[j+1]=y;v[j+2]=z;
      }
      for(let i=0;i<total;i++) {
        const b=rocks[i];
        const x=(b.x-origin[0])*inv, y=(b.y-origin[1])*inv, z=(b.z-origin[2])*inv;
        const depth=m[2]*x+m[5]*y+m[8]*z+1;
        if(depth<=.001) continue;
        const pad=depth+b.radius*radiusScale*4;
        if(Math.abs(m[0]*x+m[6]*z)*lens[0]>pad || Math.abs(m[1]*x+m[4]*y+m[7]*z)*lens[1]>pad) continue;
        const px=focal*b.radius*radiusScale/depth;
        if(showModels && px>1.45) {
          nearby.push({b,x,y,z,px,depth});
          continue;
        }
        // В реальном масштабе точки служат маркерами только на общем плане.
        if((distance<.45 && scale<.7 && px<.3) || px<.67*close) continue;
        addDot(b,x,y,z);
      }
      nearby.sort((a,b)=>b.px-a.px);
      const cap=mobile?48:quality==='heavy'?196:114;
      for(let i=0;i<nearby.length;i++) {
        const {b,x,y,z,px,depth}=nearby[i];
        if(i>=cap) { addDot(b,x,y,z); continue; }
        const detail=px>10 && stats.near<(mobile?8:28);
        const g=meshGroups[Math.floor(b.index/6)%3+(detail?3:0)];
        if(!g.mesh) {
          const shape=[[1.24,.69,1.03],[.85,1.03,1.17],[1.34,.9,.72]][g.id%3];
          g.mesh=build([...shape,.128,detail?29:6,.104],g.id%3+83,detail?48:12,'stone');
        }
        if(detail) stats.near++; else stats.mid++;
        const spin=TAU*((days%b.rot)/b.rot+b.seed);
        // Одна запись экземпляра — центр, радиус, поворот, наклон, тон и вариация формы.
        const j=g.count++*12, dst=g.instances;
        dst[j]=x;dst[j+1]=y;dst[j+2]=z;
        dst[j+3]=Math.min(b.radius*radiusScale,depth*.34);
        dst[j+4]=Math.cos(spin);dst[j+5]=Math.sin(spin);
        dst[j+6]=b.ct;dst[j+7]=b.st;
        const albedo=.39+.46*b.shade;
        dst[j+8]=albedo*(.94+.14*b.seed);dst[j+9]=albedo*.92;
        dst[j+10]=albedo*(1.01-.27*b.seed);dst[j+11]=.73+.54*b.seed;
      }
      const first=frame.lines.length;
      for(let k=0;k<3;k++) {
        if(sizes[k]) frame.lines.push({id:'dust-'+k,xyz:dots[k].subarray(0,sizes[k]*3),tint:colors[k],size:1+k*.29});
        stats.dots+=sizes[k];
      }
      if(canReuse) overview={days:lastDays,scale,total,distance,lens,matrix:m,
        lines:frame.lines.slice(first),dots:stats.dots};
      stats.groups=meshGroups.filter(g=>g.count).length;
      frame.rocks=meshGroups;
    }
    return {tour,update,render,stats};
  }
  window.BHSolarBelt={create,named,prepareNamed,count};
})();
