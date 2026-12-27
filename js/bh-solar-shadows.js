// Предварительный отбор в double. На GPU передаются смещения относительно
// приёмника в единицах его радиуса, чтобы сохранить точность у далёких планет.
(function(){
  'use strict';
  function prepare(bodies,enabled,mobile) {
    const solarRadius=bodies[0].r;
    let total=0;
    for(const b of bodies) {
      b.shadow ||= new Float32Array(16);
      const data=b.shadow;
      data.fill(0);
      data[3]=b.feature;
      if(!enabled || !b.a || b.minor || !b.visible || b.px<(mobile?4:1.6)) continue;
      const dist=Math.hypot(...b.p);
      data[0]=solarRadius/dist;
      data[1]=b.r/dist;
      const candidates=[];
      for(const other of bodies) {
        if(other.parent!==b && b.parent!==other) continue;
        const x=other.p[0]-b.p[0],y=other.p[1]-b.p[1],z=other.p[2]-b.p[2];
        const along=x*b.light[0]+y*b.light[1]+z*b.light[2];
        if(along<=0 || along>=dist) continue;
        const lateral=Math.hypot(x-along*b.light[0],y-along*b.light[1],z-along*b.light[2]);
        const span=other.r+along*solarRadius/dist;
        if(lateral>b.r+span || span/b.r*b.px<.32) continue;
        candidates.push({x,y,z,r:other.r,weight:Math.min(other.r/along,1)*span});
      }
      candidates.sort((a,b)=>b.weight-a.weight);
      data[2]=Math.min(mobile?2:3,candidates.length);
      total+=data[2];
      for(let i=0;i<data[2];i++) {
        const c=candidates[i];
        data.set([c.x/b.r,c.y/b.r,c.z/b.r,c.r/b.r],4+i*4);
      }
    }
    return total;
  }
  // При реальных размерах узкая полоса тени может пройти мимо центра
  // много раз подряд. Ищем соединения с шагом синодического месяца.
  // Во время поиска не изменяем ни часы симуляции, ни положения остальных тел.
  function findEarth(days,scale,byId,update) {
    const {earth,moon,sun}=byId;
    const {scaled,anomaly,position,AU}=window.BHSolarData;
    const tau=2*Math.PI, synodic=1/(1/moon.period-1/earth.period);
    const planet={...earth,axis:scaled(earth.a,earth.orbit,scale)};
    const axis=scaled(moon.a,moon.orbit,scale);
    const radius=scaled(earth.km/AU,earth.size,scale);
    const sunRadius=scaled(sun.km/AU,sun.size,scale);
    const moonRadius=scaled(moon.km/AU,moon.size,scale);
    let time=days+synodic/2,best=null,closest=Infinity;
    for(let i=0;i<60;i++) {
      for(let j=0;j<5;j++) {
        const p=position(planet,anomaly(planet,time));
        const angle=Math.atan2(-p[2]*Math.cos(moon.tilt),-p[0]);
        const delta=angle-anomaly(moon,time);
        time+=Math.atan2(Math.sin(delta),Math.cos(delta))*synodic/tau;
      }
      const p=position(planet,anomaly(planet,time)),dist=Math.hypot(...p);
      const vertical=Math.abs(p[2]*Math.sin(moon.tilt))/dist;
      const miss=axis*vertical;
      const penumbra=moonRadius+axis*sunRadius/dist;
      if(time>days+1e-4 && miss<radius+penumbra && miss<closest) {
        best=time;
        closest=miss;
        if(miss<radius*.8) break;
      }
      // Если центрального затмения пока нет, показываем видимое касание.
      if(i>=16 && closest<radius) break;
      time+=synodic;
    }
    if(best!==null) update(best,scale);
    return best;
  }
  window.BHSolarShadows={prepare,findEarth};
})();
