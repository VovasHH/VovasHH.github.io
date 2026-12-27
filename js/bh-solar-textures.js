// Solar System Scope (CC BY 4.0). Карты хранятся на сайте, справка и лицензия в настройках.
// Загружаем видимые тела по мере приближения. Не держим распакованные снимки в JS.
(function () {
  'use strict';
  const large = new Set(['earth','moon','mars','jupiter']);
  const layers = {
    earth:['earth-night','earth-clouds','earth-specular'],
    saturn:['saturn-ring']
  };
  function create(upload, release, repaint, maxSize) {
    const cache=new Map(), failures=new Set();
    let wanted=new Set(), hero='', stamp=0, pending=0, disposed=false;
    const url=name=>'assets/solar/'+name+(name==='saturn-ring'?'.png':'.jpg');
    async function load(name, width) {
      pending++;
      try {
        const response=await fetch(url(name));
        if(!response.ok) throw Error(response.status);
        const blob=await response.blob();
        if(disposed || !wanted.has(name)) return;
        const bitmap=await createImageBitmap(blob, {
          ...(width ? {resizeWidth:width,resizeHeight:width/2,resizeQuality:'high'} : {}),
          premultiplyAlpha:'none',colorSpaceConversion:'none'
        });
        try {
          if(disposed || !wanted.has(name)) return;
          const item=cache.get(name);
          item.handle=upload(bitmap);
          item.width=bitmap.width;
        } finally { bitmap.close(); }
      } catch(err) {
        failures.add(name);
        console.warn('Карта поверхности недоступна',name,err);
      } finally {
        pending--;
        if(!cache.get(name)?.handle) cache.delete(name);
        if(!disposed) repaint();
      }
    }
    function evict(key,item) {
      if(item.handle) release(item.handle);
      cache.delete(key);
    }
    function prepare(frame) {
      stamp++;
      const {bodies,focus,quality,dpr,mobile}=frame;
      const limit=mobile?5:7;
      wanted=new Set();
      hero='';
      let size=0;
      const add=b=>{
        if(!b || b.type<0 || b.minor || b.parent && !window.BHSolarMoons.surfaces.has(b.id)) return;
        wanted.add(b.id);
        for(const key of layers[b.id]||[]) {
          if(mobile && wanted.size>=limit) break;
          wanted.add(key);
        }
      };
      add(focus);
      for(const b of bodies) if(b.visible && b.px*dpr>(mobile?14:9) && (!mobile||wanted.size<limit)) add(b);
      if(!mobile && focus && large.has(focus.id) && quality==='heavy' && maxSize>=4096 &&
         focus.px*dpr>300 && !matchMedia('(pointer:coarse)').matches) {
        // Исходник 8k_jupiter.jpg от Solar System Scope имеет ширину 4096.
        const full=focus.id!=='jupiter' && focus.px*dpr>590 && maxSize>=8192;
        size=full?8192:4096;
        hero=focus.id+'-8k';
        wanted.add(hero);
      }
      for(const [name,item] of cache) {
        if(item.handle && name.endsWith('-8k') && (name!==hero || item.width!==size)) evict(name,item);
        else if(wanted.has(name)) item.stamp=stamp;
      }
      // Ограничиваем число декодирований. Ожидающие файлы продолжат загрузку после repaint().
      for(const name of wanted) {
        if(pending>=(mobile?1:2)) break;
        if(!cache.has(name) && !failures.has(name)) {
          cache.set(name,{stamp});
          const width=mobile && name!=='saturn-ring'?1024:name===hero && size===4096?4096:0;
          load(name,width);
        }
      }
      if(cache.size>limit) {
        const stale=[...cache].filter(([key,item])=>item.handle && !wanted.has(key));
        stale.sort((a,b)=>a[1].stamp-b[1].stamp);
        for(const [key,item] of stale) {
          if(cache.size<=limit) break;
          evict(key,item);
        }
      }
    }
    function forBody(b) {
      const read=name=>cache.get(name)?.handle || null;
      const extras=layers[b.id] || [];
      return [(hero===b.id+'-8k' && read(hero)) || read(b.id),
              read(extras[0]),read(extras[1]),read(extras[2])];
    }
    function dispose() {
      disposed=true;
      for(const [key,item] of cache) if(item.handle) evict(key,item);
    }
    function report() {
      return {ready:[...cache].filter(([,v])=>v.handle).map(([k])=>k),
        pending,failed:[...failures],width:cache.get(hero)?.width||0};
    }
    return {prepare,forBody,report,dispose};
  }
  window.BHSolarTextures={create};
})();
