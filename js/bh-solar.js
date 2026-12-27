// Орбитальная камера и ввод. Все расстояния в а.е. относительно выбранного тела.
// Кадры подаёт game.js, в том числе во время перелёта. Отдельного rAF нет.
(function () {
  'use strict';
  const Data=window.BHSolarData, TAU=2*Math.PI;
  const clamp=(v,a,b)=>Math.max(a,Math.min(v,b));
  const mix=(a,b,t)=>a+(b-a)*t;
  const ease=t=>t*t*(3-2*t);
  const ZERO=[0,0,0];
  const rates=[1,3600,86400,2592000,31557600];
  const speedLabels=['1×','1 ч/с','1 д/с','30 д/с','год/с'];

  function create(controls) {
    const {rotation,inertia,reduced,quality}=controls;
    const {bodies,byId,update}=Data.create();
    let canvas=document.createElement('canvas'),renderer;
    const input=[];
    function listen(...args) {
      input.push(args);
      canvas.addEventListener(...args);
    }
    const el=name=>document.getElementById('solar-'+name);
    const pick=el('pick'), labels=el('labels'), scaleInput=el('scale');
    const paths=el('paths'), names=el('names'), belt=el('belt');
    const state={paused:false, speed:0};
    let days=Date.now()/86400000-10957.5;
    let scale=1, scaleTarget=1, focus=null, flight=null, lastFrame=null;
    let yaw=.35, pitch=.71, zoom=1, yawT=yaw, pitchT=pitch, zoomT=1;
    let vy=0, vp=0, dirty=true, audioMotion={};
    const redraw=()=>{dirty=true;};
    const physics=el('physics');
    let plasma=null, activity=0;
    function setPhysics(on) {
      state.physics=!!on && renderer.mode!=='Canvas 2D';
      physics.disabled=renderer.mode==='Canvas 2D';
      physics.setAttribute('aria-pressed',String(state.physics));
      el('physics-value').textContent=physics.disabled?'Недоступно':state.physics?'Вкл':'Выкл';
      if(!state.physics) plasma=null;
      dirty=true;
    }
    physics.onclick=()=>setPhysics(!state.physics);
    // У canvas нельзя поменять тип контекста. Сохраняем камеру и переносим
    // обработчики на новый холст при потере устройства или ошибке WebGPU.
    function useGL(reason) {
      if(reason) console.warn('Солнечная система переходит на WebGL2',reason);
      if(renderer) {
        cancel();
        renderer.dispose?.();
      }
      const old=canvas;
      canvas=document.createElement('canvas');
      try { renderer=window.BHSolarGL.create(canvas,redraw); }
      catch(error) {
        console.warn('WebGL2 недоступен',error);
        canvas=document.createElement('canvas');
        renderer=null;
      }
      if(!renderer) renderer=fallback(canvas);
      for(const args of input) canvas.addEventListener(...args);
      if(old.parentNode) old.replaceWith(canvas);
      setPhysics(state.physics);
      controls.modeChanged?.();
    }
    if(controls.device && window.BHSolarGPU) {
      try {
        renderer=window.BHSolarGPU.create(canvas,controls.device,redraw,reason=>{
          if(renderer?.mode==='WebGPU') useGL(reason);
        });
      } catch(error) { useGL(error); }
    }
    if(!renderer) useGL();
    setPhysics(false);
    const pointers=new Map();
    let drag=null, span=0;
    const buttons=new Map();
    labels.replaceChildren();
    pick.length=1;
    for (const body of bodies) {
      const btn=document.createElement('button');
      btn.type='button'; btn.className='solar-label'; btn.hidden=true;
      btn.textContent=body.name;
      btn.dataset.body=body.id;
      btn.addEventListener('click',()=>select(body.id));
      labels.appendChild(btn); buttons.set(body,btn);
      pick.add(new Option(body.name,body.id));
    }
    function syncScale(value) {
      scaleTarget=clamp(value,0,1);
      const pct=Math.round(scaleTarget*100);
      scaleInput.value=String(pct);
      scaleInput.style.setProperty('--p',pct+'%');
      el('scale-out').textContent=pct===0?'Реалистичный':pct===100?'Обзорный':pct+'%';
      el('real').setAttribute('aria-pressed',String(pct===0));
      el('overview').setAttribute('aria-pressed',String(pct===100));
      dirty=true;
    }
    syncScale(1);
    scaleInput.oninput=()=>syncScale(Number(scaleInput.value)/100);
    el('real').onclick=()=>syncScale(0);
    el('overview').onclick=()=>syncScale(1);
    for (const control of [paths,names,belt]) control.onchange=()=>{dirty=true;};
    function resetSettings() {
      paths.checked=names.checked=belt.checked=true;
      setPhysics(false);
      syncScale(1);
    }
    function select(id) {
      if (id && !byId[id]) return false;
      flight=!reduced() && lastFrame ? {
        from:flight ? null : focus, start:lastFrame.origin, distance:lastFrame.distance, t:0
      } : null;
      focus=byId[id] || null;
      pick.value=id;
      zoomT=zoom=1;
      vy=vp=0; yawT=yaw; pitchT=pitch;
      if (focus && focus.type!==0 && focus.light) {
        // При первом подлёте показываем освещённую сторону и терминатор.
        // Дальше камера следует только за центром, её угол задаёт пользователь.
        const a=Math.atan2(focus.light[0],focus.light[2])+.63;
        yawT=a+TAU*Math.round((yaw-a)/TAU);
        pitchT=focus.type===6 ? -.26 : .32;
      }
      dirty=true;
      return true;
    }
    pick.onchange=()=>select(pick.value);
    function resetCamera() {
      select('');
      yawT=.35+TAU*Math.round((yaw-.35)/TAU);
      pitchT=.71;
    }
    function changeZoom(factor) {
      zoomT=clamp(zoomT*factor,focus ? (focus.id==='saturn' ? .32 : .29) : .018,
        focus ? Math.max(24,byId.neptune.axis*4/(focus.r*8)) : 3.5);
      dirty=true;
    }
    function cancel() {
      drag=null; span=0; vy=vp=0;
      for(const id of pointers.keys()) if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
      pointers.clear();
    }
    function hit(x,y) {
      // Не теряем маленькие объекты при реалистичном масштабе.
      const options=bodies.filter(b=>b.visible && Math.hypot(x-b.x,y-b.y)<Math.max(13,b.px));
      options.sort((a,b)=>Math.hypot(x-a.x,y-a.y)-Math.hypot(x-b.x,y-b.y));
      if(options.length) select(options[0].id);
    }
    listen('wheel',e=>{
      e.preventDefault();
      const delta=e.deltaY*(e.deltaMode===1?18:e.deltaMode===2?240:1);
      changeZoom(Math.exp(clamp(delta,-160,160)*.0014));
    },{passive:false});
    function pinch() {
      const [a,b]=pointers.values();
      return Math.max(4,Math.hypot(a.x-b.x,a.y-b.y));
    }
    function begin(p,moved) {
      drag={x:p.x,y:p.y,amount:0,moved,samples:[{t:performance.now(),theta:yawT,phi:pitchT}]};
    }
    listen('pointerdown',e=>{
      if (e.button!==0 || pointers.size>=2) return;
      const p={x:e.clientX,y:e.clientY};
      pointers.set(e.pointerId,p);
      try { canvas.setPointerCapture(e.pointerId); } catch {}
      vy=vp=0;
      if(pointers.size===2) {span=pinch(); drag=null;} else begin(p,false);
    });
    listen('pointermove',e=>{
      const p=pointers.get(e.pointerId);
      if(!p) return;
      p.x=e.clientX; p.y=e.clientY;
      if(pointers.size===2) {
        const d=pinch(); changeZoom(span/d); span=d; return;
      }
      const dx=p.x-drag.x,dy=p.y-drag.y;
      drag.amount+=Math.hypot(dx,dy);
      drag.x=p.x; drag.y=p.y;
      if(drag.amount>4) drag.moved=true;
      yawT+=rotation.yaw(dx);
      pitchT=clamp(pitchT+rotation.pitch(dy),-1.55,1.55);
      rotation.sample(drag,performance.now(),yawT,pitchT);
      dirty=true;
    });
    function end(e) {
      if(!pointers.delete(e.pointerId)) return;
      if(pointers.size) {begin(pointers.values().next().value,true);return;}
      if(drag && e.type==='pointerup'){
        if(!drag.moved){
          const r=canvas.getBoundingClientRect();
          hit(e.clientX-r.left,e.clientY-r.top);
        } else if(!reduced() && inertia()>0) {
          const v=rotation.release(drag.samples,performance.now());
          if(v){vy=v.theta; vp=v.phi;}
        }
      }
      drag=null;
    }
    for(const name of ['pointerup','pointercancel','lostpointercapture']) listen(name,end);
    window.addEventListener('blur',cancel);

    // Видимые орбиты и пояс. Порядок и фазы частиц детерминированы.
    let seed=21733;
    function random(){ seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296; }
    const rocks=Array.from({length:3200},()=>{
      const a=2.12+random()*1.14;
      return {a,angle:random()*TAU,inc:(random()-.5)*.16,node:random()*TAU,period:365.256*a**1.5};
    });
    function tracks(origin,distance) {
      const lines=[];
      function vertex(arr,i,p) {
        for(let j=0;j<3;j++) arr[i*3+j]=(p[j]-origin[j])/distance;
      }
      if(paths.checked) for(const b of bodies) {
        if(!b.a || b.axis/distance<.009 || b.axis/distance>250 || (b===focus && distance<20*b.r)) continue;
        if(b.parent && distance>b.parent.axis*.9 && focus!==b.parent) continue;
        const count=quality()==='light'?128:256;
        const xyz=new Float32Array(count*3);
        for(let i=0;i<count;i++) vertex(xyz,i,Data.position(b,TAU*i/count));
        lines.push({xyz,tint:b===focus?[.85,.81,.56,.52]:[.5,.68,.91,b.parent ? .26 : .32]});
      }
      if(belt.checked && distance>.015) {
        const n=quality()==='light'?750:quality()==='medium'?1600:rocks.length;
        const xyz=new Float32Array(n*3);
        for(let i=0;i<n;i++) {
          const b=rocks[i], t=b.angle+TAU*(days%b.period)/b.period;
          const a=Data.scaled(b.a,1.59+(b.a-2.12)*.18,scale);
          vertex(xyz,i,[a*Math.cos(t),a*b.inc*Math.sin(t+b.node),a*Math.sin(t)]);
        }
        lines.push({xyz,tint:[.91,.79,.64,.48],size:1.15});
      }
      return lines;
    }

    function project(p,m) {
      return [m[0]*p[0]+m[3]*p[1]+m[6]*p[2],
              m[1]*p[0]+m[4]*p[1]+m[7]*p[2],
              m[2]*p[0]+m[5]*p[1]+m[8]*p[2]+1];
    }
    function render(width,height,proximity=1) {
      const mode=quality();
      const dpr=Math.min(window.devicePixelRatio||1,mode==='light'?1:mode==='medium'?1.5:2);
      const w=Math.round(width*dpr),h=Math.round(height*dpr);
      if(canvas.width!==w || canvas.height!==h) {canvas.width=w; canvas.height=h;}
      update(days,scale);
      const min=Math.min(width,height), focal=min*1.22;
      const lens=[2*focal/width,2*focal/height];
      const cy=Math.cos(yaw),sy=Math.sin(yaw),cp=Math.cos(pitch),sp=Math.sin(pitch);
      const matrix=[cy,-sy*sp,-sy*cp, 0,cp,-sp, -sy,-cy*sp,-cy*cp];
      const extent=byId.neptune.axis;
      const wide=Math.max(2.42,3.01*min/width)*extent;
      let distance=zoom*(focus ? focus.r*(focus.type===6 ? 10 : 7.6) : wide);
      let origin=focus ? focus.p : ZERO;
      // Дуга в координатах «центр, дистанция». При длинном перелёте сначала
      // отъезжаем от текущей планеты, переводим взгляд и приближаем новую.
      // Иначе при реальных пропорциях почти весь перелёт видна пустота.
      function flyFrom(start,near,t) {
        const span=2.8*Math.hypot(...origin.map((v,i)=>v-start[i]));
        const length=Math.acosh(1+((near-distance)**2+span**2)/(2*near*distance));
        if(length<1e-7) return;
        const a=Math.sinh((1-t)*length)/near, b=Math.sinh(t*length)/distance;
        origin=origin.map((v,i)=>mix(start[i],v,b/(a+b)));
        distance=Math.sinh(length)/(a+b);
      }
      if(flight) flyFrom(flight.from?.p || flight.start,flight.distance,ease(flight.t));
      if(proximity<1) flyFrom(ZERO,wide*18,ease(proximity));
      for(const b of bodies){
        b.v=project(b.p.map((v,i)=>(v-origin[i])/distance),matrix);
        b.rad=b.r/distance;
        const [x,y,z]=b.v;
        b.x=width/2+focal*x/z; b.y=height/2-focal*y/z; b.px=focal*b.rad/z;
        const margin=Math.max(2,b.px*(b.type===0?8:b.type===6?3:1.6));
        b.visible=z>0 && b.x>-margin && b.x<width+margin && b.y>-margin && b.y<height+margin;
        const length=Math.hypot(...b.p)||1;
        b.light=b.p.map(v=>-v/length);
      }
      const sun=byId.sun;
      if(state.physics && sun.visible && sun.px*dpr>8 && !plasma) plasma=window.BHSolarPhysics.create();
      const frame={matrix,lens,bodies,lines:tracks(origin,distance),dpr,width,height,origin,distance,
        focus,quality:mode,activity,physics:state.physics,plasma,
        clouds:(days%13)/13,steps:mode==='light'?5:mode==='medium'?8:12};
      for(const b of bodies) {
        if(!b.visible) continue;
        const pad=b.type===0?6:b.type===6?2.4:b.air?1.13:1.04;
        const bound=pad*b.px*(1+Math.hypot(b.v[0],b.v[1])/b.v[2]) /
          Math.max(.05,1-pad*b.rad/b.v[2])+2;
        b.box=[2*b.x/width-1,1-2*b.y/height,2*bound/width,2*bound/height];
      }
      renderer.draw(frame);
      if(proximity===1) {
        lastFrame=frame;
        layout(width,height);
      }
      dirty=false;
    }

    function layout(width,height) {
      const boxes=[];
      const small=width<500;
      for(const b of bodies) {
        const button=buttons.get(b);
        const bw=small?65:76;
        let y=b.y+Math.max(3,b.px)+5;
        let x=clamp(b.x,bw/2+3,width-bw/2-3);
        let show=names.checked && b.visible && !(focus===b && b.px>18) &&
          b.px<height*.13 && b.x>=0 && b.x<width &&
          b.y>46 && b.y<height-55 && (!b.parent || b.px>1.3 && (focus===b.parent || focus?.parent===b.parent));
        if(show) {
          show=false;
          for(const pos of [y,b.y-Math.max(3,b.px)-28]) {
            if(pos<45 || pos>height-76 || (pos<99 && Math.abs(x-width/2)<130)) continue;
            if(boxes.some(box=>Math.abs(box.x-x)<bw && Math.abs(box.y-pos)<24)) continue;
            if(bodies.some(o=>o!==b && o.visible && (!o.parent || o.px>1.3) &&
              Math.abs(o.x-x)<bw/2+o.px*(o.type===6?2.32:1) &&
              Math.abs(o.y-pos-11)<13+o.px*(o.type===6?1.34:1))) continue;
            show=true; y=pos; boxes.push({x,y}); break;
          }
        }
        if(button.hidden===show) button.hidden=!show;
        if(show) {
          button.style.transform='translate('+x.toFixed(1)+'px,'+y.toFixed(1)+'px) translateX(-50%)';
          // Отмечаем положение слишком маленького тела, не меняя его физический радиус.
          button.classList.toggle('is-point',b.px<1.6);
          if(b.px<1.6) {
            button.style.setProperty('--dx',(b.x-x).toFixed(1)+'px');
            button.style.setProperty('--dy',(b.y-y).toFixed(1)+'px');
          }
        }
      }
      const detail=focus ? (focus.parent ? focus.parent.name+' · ' : '')+
        'Ø '+Math.round(2*focus.km).toLocaleString('ru-RU')+' км' : 'Выберите планету или спутник';
      if(el('detail').textContent!==detail) el('detail').textContent=detail;
    }

    function tick(dt,paused,width,height) {
      if(!paused) {
        const rate=rates[state.speed];
        days+=dt*rate/86400;
        activity+=dt*Math.min(3,1+Math.log10(rate)*.3);
        if(plasma && byId.sun.visible && byId.sun.px>4) plasma.step(dt,rate);
        dirty=true;
      }
      const still=reduced();
      if(flight){
        flight.t+=dt/(scale<.5 ? 1.8 : 1.12);
        if(flight.t>=1 || still) flight=null;
        dirty=true;
      }
      if(still || !inertia()) vy=vp=0;
      if(!pointers.size && (vy || vp)) {
        yawT+=vy*dt; pitchT=clamp(pitchT+vp*dt,-1.55,1.55);
        const decay=rotation.decay(dt,inertia());
        vy*=decay; vp*=decay;
        if(Math.abs(vy)+Math.abs(vp)<.002) vy=vp=0;
      }
      const prevYaw=yaw, prevPitch=pitch, prevZoom=zoom;
      const k=still?1:rotation.follow(dt);
      function follow(v,t,s) {return Math.abs(t-v)<.000001?t:mix(v,t,s);}
      const turn=flight ? 1-Math.exp(-7*dt) : k;
      yaw=follow(yaw,yawT,turn); pitch=follow(pitch,pitchT,turn);
      zoom=follow(zoom,zoomT,still?1:1-Math.exp(-9*dt));
      const next=follow(scale,scaleTarget,still?1:1-Math.exp(-10*dt));
      if(scale!==next || yaw!==prevYaw || pitch!==prevPitch || zoom!==prevZoom) dirty=true;
      scale=next;
      audioMotion={orbit:clamp(Math.hypot(yaw-prevYaw,pitch-prevPitch)/dt,0,1),
        orbitDir:clamp((yaw-prevYaw)/dt,-1,1),approach:clamp(Math.log(prevZoom/zoom)/dt,-1,1)};
      if(dirty) render(width,height);
    }
    return {
      get canvas(){return canvas;},
      render,tick,select,cancel,resetSettings,resetCamera,state,speedLabels,
      get mode(){return renderer.mode;},
      get motion(){return audioMotion;},
      get info(){return {days,scale,focus:focus?.id||'',yaw,pitch,zoom,flight:!!flight,rate:rates[state.speed],
        distance:lastFrame?.distance,mode:renderer.mode,physics:state.physics,plasmaStep:plasma?.version||0,
        textures:renderer.report?.(),activity,
        bodies:bodies.map(b=>({id:b.id,x:b.x,y:b.y,px:b.px,r:b.r,axis:b.axis,p:b.p}))};}
    };
  }

  // Для браузеров с WebGPU у ЧД, но без контекста WebGL2 на следующем холсте.
  function fallback(canvas) {
    const c=canvas.getContext('2d');
    const colors=['#ffc158','#ae9a8d','#ecd690','#448dde','#cc6b43','#d0a782','#e4c384','#8dcace','#395fd4'];
    function draw({width,height,dpr,bodies,matrix,lens,lines}) {
      c.setTransform(dpr,0,0,dpr,0,0);
      c.fillStyle='#070a15';c.fillRect(0,0,width,height);
      const m=matrix;
      for(const {xyz,size} of lines) {
        c.beginPath(); c.fillStyle='#797260'; c.strokeStyle='#273651';
        for(let i=0;i<xyz.length;i+=3) {
          const x=xyz[i], y=xyz[i+1], z=xyz[i+2];
          const d=m[2]*x+m[5]*y+m[8]*z+1;
          if(d<=.005)continue;
          const sx=(1+(m[0]*x+m[3]*y+m[6]*z)*lens[0]/d)*width/2;
          const sy=(1-(m[1]*x+m[4]*y+m[7]*z)*lens[1]/d)*height/2;
          if(size)c.fillRect(sx,sy,1,1);else c.lineTo(sx,sy);
        }
        if(!size){c.closePath();c.stroke();}
      }
      for(const b of bodies.filter(b=>b.visible).sort((a,b)=>b.v[2]-a.v[2])) {
        const {x,y,px:r}=b;
        const glow=c.createRadialGradient(x-.35*r,y-.25*r,0,x,y,r);
        glow.addColorStop(0,colors[b.type]||'#ccc');
        glow.addColorStop(1,b.type===0?'#eb6d19':'#11141d');
        c.fillStyle=glow; c.beginPath(); c.arc(x,y,r,0,TAU); c.fill();
        if(b.id==='saturn'){c.strokeStyle='#b59470';c.beginPath();c.ellipse(x,y,2*r,.54*r,-.28,0,TAU);c.stroke();}
      }
    }
    return {draw,mode:'Canvas 2D'};
  }
  window.BHSolar={create};
})();
