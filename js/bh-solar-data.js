// Гелиоцентрическая модель в а.е. Y вверх, плоскость эклиптики XZ.
// Округлённые элементы J2000 и периоды: ssd.jpl.nasa.gov/planets/{approx_pos,phys_par}.html
// Спутники: Open University, Moons data table. Фазы спутников иллюстративные.
(function () {
  'use strict';
  const AU = 149597870.7, DEG = Math.PI / 180, TAU = 2 * Math.PI;
  // id, имя, радиус км, вращение в сутках, наклон оси, обзорные радиус и орбита,
  // большая полуось, e, наклон, долгота, долгота перицентра, узел, период в сутках.
  const planets = [
    ['sun','Солнце',695700,25.38,7.25,.148,0,0,0,0,0,0,0,1],
    ['mercury','Меркурий',2439.4,58.646,0,.020,.37,.387099,.205636,7.005,252.250,77.458,48.331,87.969],
    ['venus','Венера',6051.8,-243.018,2.64,.032,.64,.723336,.006777,3.395,181.979,131.602,76.68,224.701],
    ['earth','Земля',6371,.99727,23.44,.036,.94,1.000003,.016711,0,100.465,102.938,0,365.256],
    ['mars','Марс',3389.5,1.025957,25.19,.027,1.29,1.52371,.093394,1.85,-4.553,-23.944,49.56,686.98],
    ['jupiter','Юпитер',69911,.41354,3.13,.098,2.16,5.202887,.048386,1.304,34.396,14.728,100.474,4332.59],
    ['saturn','Сатурн',58232,.44401,26.73,.077,3.08,9.536676,.053862,2.486,49.954,92.599,113.662,10759.22],
    ['uranus','Уран',25362,-.71833,82.23,.055,3.96,19.18916,.047257,.773,313.238,170.954,74.017,30685.4],
    ['neptune','Нептун',24622,.67125,28.32,.052,4.71,30.06992,.00859,1.77,-55.12,44.965,131.784,60189]
  ];
  // Родитель, id, имя, радиус км, полуось км, период сут, наклон, обзорная орбита.
  const moons = [
    ['earth','moon','Луна',1737.1,384399,27.322,5.145,.096],
    ['jupiter','io','Ио',1821.6,421700,1.769,.05,.145],
    ['jupiter','europa','Европа',1560.5,671034,3.551,.471,.185],
    ['jupiter','ganymede','Ганимед',2631,1070412,7.155,.204,.234],
    ['jupiter','callisto','Каллисто',2410,1882709,16.689,.205,.29],
    ['saturn','enceladus','Энцелад',252.1,237950,1.37,.01,.205],
    ['saturn','tethys','Тефия',531,294619,1.888,.168,.229],
    ['saturn','dione','Диона',561.5,377396,2.737,.002,.254],
    ['saturn','rhea','Рея',763.5,527108,4.518,.327,.282],
    ['saturn','titan','Титан',2575.5,1221930,15.945,.349,.32],
    ['saturn','iapetus','Япет',735,3560820,79.322,7.57,.365],
    ['uranus','ariel','Ариэль',579,191020,-2.52,.26,.092],
    ['uranus','umbriel','Умбриэль',584.5,266300,-4.144,.205,.126],
    ['uranus','titania','Титания',788.5,435910,-8.706,.34,.16],
    ['uranus','oberon','Оберон',761.5,583520,-13.463,.058,.195],
    ['neptune','triton','Тритон',1352.5,354759,-5.877,23.1,.135],
    // JPL Solar System Dynamics. У Гипериона неравномерное собственное вращение.
    ['mars','phobos','Фобос',11.08,9375,.3187,1.1,.048],
    ['mars','deimos','Деймос',6.2,23457,1.2625,1.8,.075],
    ['saturn','hyperion','Гиперион',135,1481500,21.276658,.6,.342]
  ];
  const scaled = (real, overview, t) => t === 0 ? real : real * Math.pow(overview / real, t);
  function basis(inc, node, arg) {
    const n = Math.cos(node), s = Math.sin(node), c = Math.cos(inc), h = Math.sin(inc);
    function direction(a) {
      const x = Math.cos(a), z = Math.sin(a);
      return [n*x - s*z*c, z*h, s*x + n*z*c];
    }
    return [direction(arg), direction(arg + Math.PI/2)];
  }
  // Параметры оптической модели для визуализации. RGB — оттенок рассеяния,
  // w — эффективная высота слоя в радиусах тела. Для малых дисков слой усилен.
  const air = {
    venus:[1,.73,.39,.005], earth:[.19,.45,1,.0032], mars:[1,.39,.17,.004],
    jupiter:[1,.77,.57,.002], saturn:[1,.79,.51,.0025],
    uranus:[.34,.88,1,.003], neptune:[.19,.44,1,.003], titan:[1,.52,.11,.012]
  };
  function create() {
    const bodies = planets.map(([id,name,km,rotation,tilt,size,orbit,a,e,inc,L,peri,node,period],type) => ({
      id,name,km,rotation,tilt:tilt*DEG,size,orbit,a,e,period,type,air:air[id],
      phase:(L-peri)*DEG, basis:basis(inc*DEG,node*DEG,(peri-node)*DEG)
    }));
    bodies.push(...window.BHSolarBelt.named(basis));
    const byId = Object.fromEntries(bodies.map(b => [b.id,b]));
    moons.forEach(([host,id,name,km,axis,period,inc,orbit],i) => {
      const parent = byId[host];
      const tilt = host === 'earth' ? inc*DEG : parent.tilt + inc*DEG;
      const body = {id,name,parent,km,period,rotation:period,tilt,orbit,a:axis/AU,e:0,
        phase:i*2.4+.84, basis:basis(tilt,0,0), size:.005+.009*km/2631,
        air:air[id],type:id === 'io' ? 10 : id === 'titan' ? 11 : ['europa','enceladus','triton'].includes(id) ? 12 : 9};
      bodies.push(body);
      byId[id]=body;
    });
    // Для затмений достаточно связей «родитель ↔ спутники».
    for(const b of bodies) b.occluders=bodies.filter(other=>other.parent===b || b.parent===other);
    let lastScale;
    function update(days, scale) {
      const resize=lastScale!==scale;
      lastScale=scale;
      for (const b of bodies) {
        if(resize) b.r = scaled(b.km/AU,b.size,scale);
        b.spin = TAU * (days % b.rotation) / b.rotation;
        if (!b.a) { b.p = [0,0,0]; continue; }
        if(resize) b.axis = scaled(b.a,b.orbit,scale);
        const E=anomaly(b,days);
        b.p = position(b,E);
        if(b.parent) {
          // В координатах тела ось +X всегда направлена на родителя.
          b.spin=E+Math.PI;
          if(b.id==='hyperion') {
            b.spin=TAU*(days%13)/13+.81*Math.sin(days*.38);
            b.tilt=.47+.61*Math.sin(days*.21)+.36*Math.cos(days*.46);
          }
        }
      }
    }
    return { bodies, byId, update };
  }
  function anomaly(b,days) {
    const M=b.phase+TAU*(days%b.period)/b.period;
    let E=M;
    if(b.e) for(let k=0;k<5;k++) E-=(E-b.e*Math.sin(E)-M)/(1-b.e*Math.cos(E));
    return E;
  }
  function position(b,E) {
    const x=b.axis*(Math.cos(E)-b.e), z=b.axis*Math.sqrt(1-b.e*b.e)*Math.sin(E);
    const center = b.parent ? b.parent.p : [0,0,0];
    return center.map((v,i)=>v+x*b.basis[0][i]+z*b.basis[1][i]);
  }
  window.BHSolarData = { create, position, anomaly, AU, scaled };
})();
