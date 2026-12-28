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

  // Небо бесконечно далеко. При смене цели и зуме его определяет только
  // ориентация камеры. Плоскость системы наклонена к Млечному Пути.
  // Художественный угол для стартового вида. При вращении он неизменен.
  const skyTilt=.46, ct=Math.cos(skyTilt), st=Math.sin(skyTilt);
  function skyView(m) {
    const view=m.slice();
    for(let i=0;i<3;i++) {
      view[i+3]=ct*m[i+3]-st*m[i+6];
      view[i+6]=st*m[i+3]+ct*m[i+6];
    }
    return view;
  }
  // Спроецировать луч нового кадра в предыдущий, включая поля за экраном.
  // Обе матрицы ортогональны, поэтому обратная равна транспонированной.
  function reproject(view,lens,cache) {
    const old=cache.view, m=new Float32Array(9);
    for(let i=0;i<3;i++) for(let j=0;j<3;j++) {
      m[3*i+j]=(view[i]*old[j]+view[i+3]*old[j+3]+view[i+6]*old[j+6])*
        (cache.lens[j]||1)/(lens[i]||1);
    }
    for(let x=-1;x<=1;x+=2) for(let y=-1;y<=1;y+=2) {
      const z=m[2]*x+m[5]*y+m[8];
      if(z<=0 || Math.abs(m[0]*x+m[3]*y+m[6])>.995*z ||
         Math.abs(m[1]*x+m[4]*y+m[7])>.995*z) return null;
    }
    return m;
  }
  function createSky(controls) {
    let cache=null,bakes=0,previous=null;
    function plan(frame,mode,w,h,cube) {
      const {matrix,lens,quality,mobile}=frame;
      const view=skyView(matrix);
      if(cube) {
        cache=null;
        return {cube,view,lens,info:{source:'shared-cube',size:cube.size,bakes,bytes:0}};
      }
      const profiles=mode==='WebGPU'?window.BHWebGPU:window.BHWebGL;
      const profile=profiles.profileFor(quality,!mobile);
      // Целое число пикселей с каждого края сохраняет резкость в покое.
      const paddedW=w+2*Math.ceil(w*.1), paddedH=h+2*Math.ceil(h*.1);
      const limit=mobile?1024:quality==='heavy'?2560:quality==='medium'?2048:1600;
      const k=Math.min(1,limit/Math.max(paddedW,paddedH));
      const width=Math.max(2,Math.round(paddedW*k)), height=Math.max(2,Math.round(paddedH*k));
      const key=[mode,quality,mobile,w,h,lens[0],lens[1]].join('/');
      let warp=cache?.key===key && reproject(view,lens,cache);
      const refresh=!warp;
      if(refresh) {
        const expanded=[lens[0]*w/paddedW,lens[1]*h/paddedH];
        cache={view,lens:expanded,key};
        warp=reproject(view,lens,cache);
        bakes++;
      }
      return {view:cache.view,lens:cache.lens,width,height,warp,refresh,
        octaves:profile.octaves,detail:profile.detail,
        info:{source:'view',bakes,width,height,bytes:width*height*4}};
    }
    return function prepare(frame,mode,w,h) {
      if(frame.flat) return null;
      const {matrix,lens,quality,mobile}=frame;
      const cube=mode==='WebGPU' && controls.getSkyCube?.();
      // Движение планет не требует даже повторной проекции звёзд.
      if(previous && previous.mode===mode && previous.cube===cube &&
         previous.w===w && previous.h===h && previous.quality===quality &&
         previous.mobile===mobile && previous.lens[0]===lens[0] &&
         previous.lens[1]===lens[1] && matrix.every((x,i)=>x===previous.matrix[i])) {
        return previous.still;
      }
      const sky=plan(frame,mode,w,h,cube);
      previous={mode,cube,w,h,quality,mobile,lens,matrix,still:sky.refresh?{...sky,refresh:false}:sky};
      return sky;
    };
  }

  function createCatalog(el,bodies,tour,choose) {
    const panel=el('catalog'),pick=el('pick'),related=el('related');
    const up=el('up'),search=el('query'),list=el('results'),title=el('heading');
    const all={id:'',name:'Вся система'}, entries=[all,...bodies,tour];
    const root=entries.filter(b=>!b.parent && !b.minor);
    const children=new Map();
    const parent=b=>b.minor?tour:b.parent;
    for(const b of entries) {
      const host=parent(b);
      if(!host) continue;
      if(!children.has(host)) children.set(host,[]);
      children.get(host).push(b);
    }
    const normalize=s=>s.toLowerCase().trim().replaceAll('ё','е');
    const name=b=>b===tour?'Пролёт через пояс':b.name;
    const count=b=>{
      const n=children.get(b).length;
      return n+' '+(b===tour?'тела':n===1?'спутник':n<5?'спутника':'спутников');
    };
    let active=all,group=null;
    function close(restore=true) {
      if(panel.hidden) return false;
      panel.hidden=true;
      pick.setAttribute('aria-expanded','false');
      if(restore) pick.focus({preventScroll:true});
      return true;
    }
    function row(b,filter) {
      const item=document.createElement('div'),action=document.createElement('button');
      item.className='solar-row';
      action.type='button';
      action.dataset.target=b.id;
      const icon=document.createElement('span');
      icon.className='solar-icon';
      icon.dataset.id=b.id;
      icon.setAttribute('aria-hidden','true');
      action.append(icon,document.createTextNode(b===tour && !group && !filter?b.name:name(b)));
      if(active===b) action.setAttribute('aria-current','true');
      action.onclick=()=>{
        close();
        choose(b.id);
      };
      item.append(action);
      if(!filter && !group && children.has(b)) {
        const open=document.createElement('button');
        open.type='button';
        open.dataset.group=b.id;
        open.textContent=count(b);
        open.setAttribute('aria-label','Открыть группу «'+b.name+'» · '+count(b));
        open.onclick=()=>showGroup(b);
        item.append(open);
      } else {
        const hint=filter?parent(b)?.name:b===group && b!==tour?'Планета':'';
        if(hint) {
          const note=document.createElement('span');
          note.className='solar-context';
          note.textContent=hint;
          action.append(note);
        }
      }
      return item;
    }
    function renderList() {
      const query=normalize(search.value);
      const results=query ? entries.filter(b=>normalize(b.name+' '+b.id+(b===tour?' пролёт':'')).includes(query))
        : group?[group,...children.get(group)]:root;
      up.hidden=!group && !query;
      title.textContent=query?'Результаты поиска':group?.name||'Солнечная система';
      list.replaceChildren(...results.map(b=>row(b,query)));
      list.scrollTop=0;
      el('empty').hidden=!!results.length;
    }
    function focusRow(button) {
      button.focus({preventScroll:true});
      const box=list.getBoundingClientRect(),row=button.getBoundingClientRect();
      if(row.top<box.top) list.scrollTop+=row.top-box.top;
      else if(row.bottom>box.bottom) list.scrollTop+=row.bottom-box.bottom;
    }
    function showGroup(b,previous=null) {
      group=b;
      search.value='';
      renderList();
      const host=previous && Array.from(list.querySelectorAll('[data-target]'))
        .find(button=>button.dataset.target===previous.id);
      focusRow(host || list.querySelector('[aria-current]') || list.querySelector('button'));
    }
    function open(b) {
      panel.hidden=false;
      pick.setAttribute('aria-expanded','true');
      showGroup(b);
      if(!matchMedia('(pointer:coarse)').matches) search.focus({preventScroll:true});
    }
    function sync(b) {
      active=b||all;
      el('target').textContent=name(active);
      pick.firstElementChild.dataset.id=active.id;
      pick.setAttribute('aria-label','Выбор объекта · '+name(active));
      const host=parent(active);
      related.hidden=!host && !children.has(active);
      if(host) related.textContent='← '+host.name;
      else if(!related.hidden) related.textContent=count(active)+' ›';
    }
    pick.onclick=()=>open(parent(active)||(children.has(active)?active:null));
    related.onclick=()=>parent(active)?choose(parent(active).id):open(active);
    up.onclick=()=>showGroup(null,group);
    search.oninput=renderList;
    panel.onclick=e=>{if(e.target===panel) close();};
    el('dismiss').onclick=()=>close();
    panel.onkeydown=e=>{
      if(e.isComposing) return;
      const rows=Array.from(list.querySelectorAll('button[data-target]'));
      const i=rows.findIndex(b=>b.parentElement.contains(e.target));
      if(e.key==='Tab') {
        const tabs=Array.from(panel.querySelectorAll('button:not([hidden]),input'));
        if(e.shiftKey && e.target===tabs[0]) tabs.at(-1).focus();
        else if(!e.shiftKey && e.target===tabs.at(-1)) tabs[0].focus();
        else return;
      } else if(e.key==='ArrowDown' || e.key==='ArrowUp') {
        const next=e.key==='ArrowDown'?i+1:i<0?rows.length-1:i-1;
        if(rows[next]) focusRow(rows[next]);
        else search.focus({preventScroll:true});
      } else if(e.key==='Enter' && e.target===search) rows[0]?.click();
      else if(e.key==='ArrowRight' && i>=0) rows[i].nextElementSibling?.click();
      else if(e.key==='ArrowLeft' && i>=0 && !up.hidden) up.click();
      else return;
      e.preventDefault();
    };
    sync(null);
    return {close,sync};
  }

  function create(controls) {
    let prepareSky=createSky(controls);
    const {rotation,inertia,reduced,quality}=controls;
    const {bodies,byId,update}=Data.create();
    const field=window.BHSolarBelt.create();
    byId.belt=field.tour;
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
    const catalog=createCatalog(el,bodies,field.tour,id=>id?select(id):resetCamera());
    for (const body of bodies) {
      const btn=document.createElement('button');
      btn.type='button'; btn.className='solar-label'; btn.hidden=true;
      btn.textContent=body.name;
      btn.dataset.body=body.id;
      btn.addEventListener('click',()=>select(body.id));
      labels.appendChild(btn); buttons.set(body,btn);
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
    const shadows=el('shadows');
    for (const control of [paths,names,shadows]) control.onchange=()=>{dirty=true;};
    belt.onchange=()=>{
      if(!belt.checked && (focus?.minor || focus===field.tour)) resetCamera();
      dirty=true;
    };
    el('tour').onclick=()=>{
      select('belt');
      controls.closeSettings();
      pick.focus({preventScroll:true});
    };
    el('eclipse').onclick=()=>{
      const next=window.BHSolarShadows.findEarth(days,scaleTarget,byId,update);
      if(next===null) { el('eclipse-info').textContent='Не удалось найти затмение.'; return; }
      el('eclipse-info').textContent='Перенесёт к тени Луны и поставит время на паузу. Даты в модели условные.';
      days=next;
      scale=scaleTarget;
      shadows.checked=true;
      const earth=byId.earth;
      earth.light=earth.p.map(v=>-v/Math.hypot(...earth.p));
      select('earth');
      // Наблюдаем сбоку от линии Земля — Луна, чтобы Луна не закрывала тень.
      yawT=Math.atan2(earth.light[0],earth.light[2])+.5+.19*scale;
      yawT+=TAU*Math.round((yaw-yawT)/TAU);
      pitchT=clamp((byId.moon.p[1]-earth.p[1])/earth.r*.8,-.72,.72);
      zoomT=.64;
      controls.pauseAtEvent();
    };
    function resetSettings() {
      paths.checked=names.checked=belt.checked=shadows.checked=true;
      setPhysics(false);
      syncScale(1);
    }
    function rangeFor(body,wide) {
      return body ? body.r*(body.type===6 ? 10 : 7.6) : wide;
    }
    function flightTo(target) {
      if(reduced() || !lastFrame) return null;
      const {origin,distance,wide}=lastFrame;
      // При смене цели стартуем с уже показанного кадра. При обычном
      // старте продолжаем следить за движением исходного тела на орбите.
      const from=flight ? null : focus;
      const goal=target?.p || ZERO;
      const span=Math.hypot(...goal.map((v,i)=>v-origin[i]));
      const end=rangeFor(target,wide);
      const local=focus && target && (focus.parent||focus)===(target.parent||target);
      const travel=Math.log1p(span/Math.sqrt(distance*end));
      const scaleChange=Math.abs(Math.log(distance/end));
      const cost=travel+.38*scaleChange;
      const duration=local ? clamp(.46+.115*cost,.46,.94) : clamp(.84+.108*cost,.84,1.85);
      return {from,start:origin.slice(),distance,duration,t:0,arc:local?1.12:2.55};
    }
    function select(id) {
      if (id && !byId[id]) return false;
      const target=byId[id] || null;
      flight=flightTo(target);
      focus=target;
      catalog.close(false);
      catalog.sync(focus);
      zoomT=zoom=1;
      vy=vp=0; yawT=yaw; pitchT=pitch;
      if(focus?.minor || focus===field.tour) belt.checked=true;
      if(focus===field.tour) {
        const a=focus.angle;
        yawT=a+TAU*Math.round((yaw-a)/TAU);
        pitchT=.045;
      } else if (focus && focus.type!==0 && focus.light) {
        // При первом подлёте показываем освещённую сторону и терминатор.
        // Дальше камера следует только за центром, её угол задаёт пользователь.
        const a=Math.atan2(focus.light[0],focus.light[2])+.63;
        yawT=a+TAU*Math.round((yaw-a)/TAU);
        pitchT=focus.type===6 ? -.26 : .32;
      }
      dirty=true;
      return true;
    }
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

    // Храним слагаемые эллипса отдельно в double. Так для спутников
    // сохраняется порядок сложения с центром орбиты до перевода в float32.
    const orbits=new Map();
    function track(b,count,origin,distance) {
      let line=orbits.get(b);
      if(!line || line.xyz.length!==count*3) {
        line={id:b.id,xyz:new Float32Array(count*3),x:new Float64Array(count*3),
          z:new Float64Array(count*3),version:0};
        orbits.set(b,line);
      }
      const center=b.parent?.p || ZERO;
      if(line.axis!==b.axis) {
        const minor=b.axis*Math.sqrt(1-b.e*b.e);
        for(let i=0;i<count;i++) {
          const angle=TAU*i/count;
          const x=b.axis*(Math.cos(angle)-b.e),z=minor*Math.sin(angle);
          for(let j=0;j<3;j++) {
            line.x[3*i+j]=x*b.basis[0][j];
            line.z[3*i+j]=z*b.basis[1][j];
          }
        }
        line.axis=b.axis;
      } else if(line.distance===distance && center.every((v,i)=>v===line.center[i]) &&
                origin.every((v,i)=>v===line.origin[i])) return line;
      for(let j=0;j<3;j++) {
        for(let i=j;i<line.xyz.length;i+=3)
          line.xyz[i]=(center[j]+line.x[i]+line.z[i]-origin[j])/distance;
      }
      line.distance=distance;
      line.center=center.slice();
      line.origin=origin.slice();
      line.version++;
      return line;
    }
    const selectedTint=[.85,.81,.56,.52],planetTint=[.5,.68,.91,.32],moonTint=[.5,.68,.91,.26];
    function tracks(origin,distance) {
      const lines=[];
      const count=quality()==='light'?128:256;
      if(paths.checked) for(const b of bodies) {
        if(b.minor && (!belt.checked || b!==focus)) continue;
        if(!b.a || b.axis/distance<.009 || b.axis/distance>250 || (b===focus && distance<20*b.r)) continue;
        if(b.parent && distance>b.parent.axis*.9 && focus!==b.parent) continue;
        const line=track(b,count,origin,distance);
        line.tint=b===focus?selectedTint:b.parent?moonTint:planetTint;
        lines.push(line);
      }
      return lines;
    }

    function project(p,m) {
      return [m[0]*p[0]+m[3]*p[1]+m[6]*p[2],
              m[1]*p[0]+m[4]*p[1]+m[7]*p[2],
              m[2]*p[0]+m[5]*p[1]+m[8]*p[2]+1];
    }
    function render(width,height,proximity=1) {
      const mode=quality(), mobile=controls.mobile();
      const limit=mode==='light'?1:mode==='medium'?1.5:2;
      const dpr=Math.min(window.devicePixelRatio||1,limit,mobile?1.25:2);
      const w=Math.round(width*dpr),h=Math.round(height*dpr);
      if(canvas.width!==w || canvas.height!==h) {canvas.width=w; canvas.height=h;}
      update(days,scale);
      const oldAngle=field.tour.angle;
      field.update(days,scale,activity);
      if(focus===field.tour && Number.isFinite(oldAngle)) {
        const delta=field.tour.angle-oldAngle;
        const turn=delta-TAU*Math.round(delta/TAU);
        yaw+=turn; yawT+=turn;
      }
      const min=Math.min(width,height), focal=min*1.22;
      const lens=[2*focal/width,2*focal/height];
      const cy=Math.cos(yaw),sy=Math.sin(yaw),cp=Math.cos(pitch),sp=Math.sin(pitch);
      const matrix=[cy,-sy*sp,-sy*cp, 0,cp,-sp, -sy,-cy*sp,-cy*cp];
      const extent=byId.neptune.axis;
      const wide=Math.max(2.42,3.01*min/width)*extent;
      let distance=zoom*rangeFor(focus,wide);
      let origin=focus ? focus.p : ZERO;
      // Дуга в координатах «центр, дистанция». При длинном перелёте сначала
      // отъезжаем от текущей планеты, переводим взгляд и приближаем новую.
      // Иначе при реальных пропорциях почти весь перелёт видна пустота.
      function flyFrom(start,near,t,arc) {
        const span=arc*Math.hypot(...origin.map((v,i)=>v-start[i]));
        const length=Math.acosh(1+((near-distance)**2+span**2)/(2*near*distance));
        if(length<1e-7) return;
        const a=Math.sinh((1-t)*length)/near, b=Math.sinh(t*length)/distance;
        origin=origin.map((v,i)=>mix(start[i],v,b/(a+b)));
        distance=Math.sinh(length)/(a+b);
      }
      if(flight) flyFrom(flight.from?.p || flight.start,flight.distance,ease(flight.t),flight.arc);
      if(proximity<1) flyFrom(ZERO,wide*18,ease(proximity),2.55);
      for(const b of bodies){
        b.v=project(b.p.map((v,i)=>(v-origin[i])/distance),matrix);
        b.rad=b.r/distance;
        const [x,y,z]=b.v;
        b.x=width/2+focal*x/z; b.y=height/2-focal*y/z; b.px=focal*b.rad/z;
        const margin=Math.max(2,b.px*(b.type===0?8:b.type===6?3:1.6));
        b.visible=(!b.minor || belt.checked) && z>0 && b.x>-margin && b.x<width+margin && b.y>-margin && b.y<height+margin;
        const length=Math.hypot(...b.p)||1;
        b.light=b.p.map(v=>-v/length);
      }
      const sun=byId.sun;
      if(state.physics && sun.visible && sun.px*dpr>8 && !plasma) plasma=window.BHSolarPhysics.create(mobile);
      const frame={matrix,lens,bodies,lines:tracks(origin,distance),dpr,width,height,origin,distance,wide,
        focus,mobile,quality:mode,activity,physics:state.physics,plasma,flat:renderer.mode==='Canvas 2D',
        clouds:(days%13)/13,steps:mode==='light'?5:mobile?6:mode==='medium'?8:12};
      for(const b of bodies) {
        if(b.minor) window.BHSolarBelt.prepareNamed(b,mobile,mode);
        else window.BHSolarMoons.prepare(b,mobile,mode);
        if(!b.visible) continue;
        const pad=b.type===0?6:b.type===6?2.4:b.feature===11?1.45:b.air?1.13:1.04;
        const bound=pad*b.px*(1+Math.hypot(b.v[0],b.v[1])/b.v[2]) /
          Math.max(.05,1-pad*b.rad/b.v[2])+2;
        b.box=[2*b.x/width-1,1-2*b.y/height,2*bound/width,2*bound/height];
      }
      frame.shadowCount=window.BHSolarShadows.prepare(bodies,shadows.checked,mobile);
      field.render(frame,days,scale,belt.checked);
      frame.sky=prepareSky(frame,renderer.mode,w,h);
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
      // В середине длинного перелёта подписи быстро пересекают экран.
      const showNames=names.checked && !(flight?.duration>1.1 && flight.t>.1 && flight.t<.9);
      for(const b of bodies) {
        const button=buttons.get(b);
        const bw=small?65:76;
        let y=b.y+Math.max(3,b.px)+5;
        let x=clamp(b.x,bw/2+3,width-bw/2-3);
        let show=showNames && b.visible && !(focus===b && b.px>18) &&
          (!b.minor || b.px>1.3 || focus===field.tour) &&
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
      const detail=focus===field.tour ? (scale<.7?'Мелкие камни видны в обзорном масштабе':'Между Марсом и Юпитером') :
        focus ? (focus.parent ? focus.parent.name+' · ' : '')+
          'Ø '+Math.round(2*focus.km).toLocaleString('ru-RU')+' км' : 'Выберите объект';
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
      let turn=still?1:rotation.follow(dt);
      if(flight){
        const prev=ease(flight.t);
        flight.t=Math.min(1,flight.t+dt/flight.duration);
        // Поворот и движение приходят к цели на одном кадре. Угол мышью
        // можно корректировать даже по пути к движущемуся спутнику.
        turn=still || flight.t===1 ? 1 : (ease(flight.t)-prev)/Math.max(1e-12,1-prev);
        if(flight.t===1 || still) flight=null;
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
      function follow(v,t,s) {return Math.abs(t-v)<.000001?t:mix(v,t,s);}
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
      render,tick,select,cancel,resetSettings,resetCamera,state,speedLabels,closeCatalog:catalog.close,
      suspend() {
        renderer.suspend?.(focus);
        prepareSky=createSky(controls);
        dirty=true;
      },
      get mode(){return renderer.mode;},
      get motion(){return audioMotion;},
      get info(){return {days,scale,focus:focus?.id||'',yaw,pitch,zoom,flight:!!flight,rate:rates[state.speed],
        flightDuration:flight?.duration||0,
        distance:lastFrame?.distance,mode:renderer.mode,physics:state.physics,plasmaStep:plasma?.version||0,
        sky:lastFrame?.sky?.info,
        textures:renderer.report?.(),activity,mobile:lastFrame?.mobile,dpr:lastFrame?.dpr,
        eclipses:shadows.checked,shadowCount:lastFrame?.shadowCount,belt:{...field.stats},
        bodies:bodies.map(b=>({id:b.id,x:b.x,y:b.y,px:b.px,r:b.r,axis:b.axis,p:b.p,
          spin:b.spin,tilt:b.tilt,mesh:b.mesh?.n||0,shadows:b.shadow?.[2]}))};}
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
