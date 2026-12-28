// Solar System Scope (CC BY 4.0). Карты хранятся на сайте, справка и лицензия в настройках.
// Загружаем видимые тела по мере приближения. Не держим распакованные снимки в JS.
(function () {
  'use strict';
  const large = new Set(['earth','moon','mars','jupiter']);
  const layers = {
    earth:['earth-night','earth-clouds','earth-specular'],
    saturn:['saturn-ring']
  };
  function create(upload, release, repaint, maxSize, fullChain=true) {
    // WebGL строит уровни до 1×1, WebGPU — пока короткая сторона не станет 1.
    function textureBytes(w,h) {
      let sum=0;
      for(;;) {
        sum+=4*w*h;
        if((fullChain?Math.max(w,h):Math.min(w,h))===1) return sum;
        w=Math.max(1,w>>1);
        h=Math.max(1,h>>1);
      }
    }
    // Завершённые карты и запросы хранятся отдельно. До атомарной замены
    // текстуры рендерер по-прежнему видит старый уровень детализации.
    const cache=new Map(), requests=new Map(), failures=new Map(), wanted=new Set();
    let hero='', size=0, stamp=0, disposed=false, bytes=0, uploads=0;
    let limit=7, budget=0, mobile=false, pending=0;
    const url=name=>'assets/solar/'+name+(name==='saturn-ring'?'.png':'.jpg');
    function evict(key,item) {
      release(item.handle);
      bytes-=item.bytes;
      cache.delete(key);
    }
    function trim(extra=0,adding=0) {
      if(cache.size+adding<=limit && bytes+extra<=budget) return;
      // Бюджет мягкий: удаляем только карты, которые не нужны текущему кадру.
      const stale=[...cache].filter(([key])=>!wanted.has(key));
      stale.sort((a,b)=>a[1].stamp-b[1].stamp);
      for(const [key,item] of stale) {
        if(cache.size+adding<=limit && bytes+extra<=budget) break;
        evict(key,item);
      }
    }
    function cancel(name,request) {
      requests.delete(name);
      request.controller.abort();
    }
    async function load(name,width) {
      const request={width,controller:new AbortController()};
      // Отмена fetch не прерывает уже начатый createImageBitmap.
      // Держим слот до фактического завершения декодирования.
      pending++;
      requests.set(name,request);
      const current=()=>requests.get(name)===request;
      try {
        const response=await fetch(url(name),{signal:request.controller.signal});
        if(!response.ok) throw Error(response.status);
        const blob=await response.blob();
        if(!current()) return;
        const bitmap=await createImageBitmap(blob, {
          ...(width && width<8192 ? {resizeWidth:width,resizeHeight:width/2,resizeQuality:'high'} : {}),
          premultiplyAlpha:'none',colorSpaceConversion:'none'
        });
        try {
          if(!current()) return;
          // RGBA8 + цепочка mip-уровней. Старая карта живёт до успешной загрузки.
          const cost=textureBytes(bitmap.width,bitmap.height);
          trim(cost,cache.has(name)?0:1);
          const handle=upload(bitmap);
          const old=cache.get(name);
          if(old) evict(name,old);
          cache.set(name,{handle,width:bitmap.width,target:width,stamp,bytes:cost});
          bytes+=cost;
          uploads++;
          failures.delete(name);
          trim();
        } finally { bitmap.close(); }
      } catch(err) {
        if(current()) {
          failures.set(name,width);
          console.warn('Карта поверхности недоступна',name,err);
        }
      } finally {
        pending--;
        if(current()) requests.delete(name);
        if(!disposed && wanted.size) repaint();
      }
    }
    function target(name) {
      if(name===hero) return size;
      return mobile && name!=='saturn-ring'?1024:0;
    }
    function prepare(frame) {
      if(disposed) return;
      stamp++;
      const {bodies,focus,quality,dpr}=frame;
      mobile=frame.mobile;
      limit=mobile?5:7;
      budget=(mobile?16:224)*1024*1024;
      wanted.clear();
      function add(b) {
        if(!b || b.type<0 || b.minor || b.parent && !window.BHSolarMoons.surfaces.has(b.id)) return;
        wanted.add(b.id);
        for(const key of layers[b.id]||[]) {
          if(mobile && wanted.size>=limit) break;
          wanted.add(key);
        }
      }
      add(focus);
      const largeName=focus && large.has(focus.id)?focus.id+'-8k':'';
      const previous=hero===largeName?size:0;
      const px=focus?focus.px*dpr:0;
      hero='';
      size=0;
      // Повышаем качество при прежних 300/590 px. При отдалении оставляем
      // более подробную карту до 260/510 px, включая ещё загружаемый уровень.
      if(largeName && !mobile && quality==='heavy' && maxSize>=4096 &&
         px>(previous?260:300) && !matchMedia('(pointer:coarse)').matches) {
        hero=largeName;
        size=focus.id!=='jupiter' && maxSize>=8192 && px>(previous===8192?510:590)?8192:4096;
        wanted.add(hero);
      }
      for(const b of bodies) if(b.visible && b.px*dpr>(mobile?14:9) && (!mobile||wanted.size<limit)) add(b);
      for(const [name,item] of cache) {
        if(name.endsWith('-8k') && name!==hero) evict(name,item);
        else if(wanted.has(name)) item.stamp=stamp;
      }
      for(const [name,request] of requests) {
        if(!wanted.has(name) || request.width!==target(name)) cancel(name,request);
      }
      trim();
      for(const name of wanted) {
        if(pending>=(mobile?1:2)) break;
        const width=target(name);
        if(!requests.has(name) && cache.get(name)?.target!==width && failures.get(name)!==width)
          load(name,width);
      }
    }
    function forBody(b) {
      const read=name=>cache.get(name)?.handle || null;
      const extras=layers[b.id] || [];
      return [(hero===b.id+'-8k' && read(hero)) || read(b.id),
              read(extras[0]),read(extras[1]),read(extras[2])];
    }
    function suspend(focus) {
      for(const [name,request] of requests) cancel(name,request);
      wanted.clear();
      hero='';
      size=0;
      // Оставляем базовые слои выбранного тела для первого кадра возврата.
      for(const [name,item] of cache) {
        if(!focus || (name!==focus.id && !layers[focus.id]?.includes(name))) evict(name,item);
      }
    }
    function dispose() {
      disposed=true;
      suspend(null);
    }
    function report() {
      let inactiveBytes=0;
      for(const [name,item] of cache) if(!wanted.has(name)) inactiveBytes+=item.bytes;
      return {ready:[...cache.keys()],pending,failed:[...failures.keys()],inactiveBytes,
        width:cache.get(hero)?.width||0,bytes,budget,uploads};
    }
    return {prepare,forBody,report,suspend,dispose};
  }
  window.BHSolarTextures={create};
})();
