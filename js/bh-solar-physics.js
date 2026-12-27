// Упрощённый перенос тепла в поверхностном слое Солнца на сетке долгота × широта.
// Безразмерные температура и скорость. Вращение отклоняет потоки, нагрев вызывает
// растекание горячих ячеек. Это двумерная визуальная модель, без решения полной МГД.
(function () {
  'use strict';
  const stepTime=1/24;
  const clamp=(v,lo,hi)=>Math.max(lo,Math.min(v,hi));
  function create(mobile=false) {
    const W=mobile?96:192,H=W/2,N=W*H;
    const field=()=>new Float32Array(N);
    let heat=field(),vx=field(),vy=field(),nt=field(),nx=field(),ny=field();
    const source=field(), spin=new Float32Array(H), pixels=new Uint8Array(N*4);
    let seed=83921;
    function noise(){seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;}
    for(let i=0;i<N;i++) {
      source[i]=noise();
      heat[i]=.22+.56*source[i];
      vx[i]=(noise()-.5)*.24;
      vy[i]=(noise()-.5)*.24;
    }
    for(let i=0;i<H;i++) spin[i]=.038*Math.sin(Math.PI*(i/H-.5));
    let version=0,carry=0;
    function advance() {
      for(let y=0;y<H;y++) {
        const row=y*W, north=Math.max(0,y-1)*W,south=Math.min(H-1,y+1)*W;
        const f=spin[y];
        for(let x=0;x<W;x++) {
          const i=row+x,l=x===0?i+W-1:i-1,r=x===W-1?row:i+1,u=north+x,d=south+x;
          const h=heat[i],a=vx[i],b=vy[i];
          // Схема против потока. Скорости в ячейках за шаг, число Куранта < 1.
          const ix=a>0?l:r,iy=b>0?u:d, ax=Math.abs(a),ay=Math.abs(b);
          const advected=h+ax*(heat[ix]-h)+ay*(heat[iy]-h);
          const diffusion=.062*(heat[l]+heat[r]+heat[u]+heat[d]-4*h);
          const pressure=.21;
          const flowX=a+ax*(vx[ix]-a)+ay*(vx[iy]-a);
          const flowY=b+ax*(vy[ix]-b)+ay*(vy[iy]-b);
          nx[i]=clamp(flowX*.973+pressure*(heat[l]-heat[r])+b*f,-.30,.30);
          ny[i]=(y===0||y===H-1)?0:clamp(flowY*.973+pressure*(heat[u]-heat[d])-a*f,-.30,.30);
          // Подвод энергии снизу, охлаждение пропорционально T⁴ и расширению.
          if(noise()<.023) source[i]=noise();
          const div=.5*(vx[r]-vx[l]+vy[d]-vy[u]);
          nt[i]=clamp(advected+diffusion+.042*source[i]-.16*h*h*h*h-.12*h*div,.05,1);
        }
      }
      [heat,nt]=[nt,heat]; [vx,nx]=[nx,vx]; [vy,ny]=[ny,vy];
      version++;
    }
    function encode() {
      for(let i=0;i<N;i++) {
        pixels[i*4]=Math.round(255*heat[i]);
        pixels[i*4+1]=Math.round(128+vx[i]*384);
        pixels[i*4+2]=Math.round(128+vy[i]*384);
        pixels[i*4+3]=255;
      }
    }
    function step(dt,rate) {
      // При ускорении календаря ограничиваем шаг физики для устойчивости.
      carry+=Math.min(.125,dt*Math.min(3,1+Math.log10(rate)*.3));
      const prev=version;
      while(carry>=stepTime) { advance(); carry-=stepTime; }
      if(version!==prev) encode();
    }
    for(let i=0;i<5;i++) advance();
    encode();
    return {step,pixels,width:W,height:H,get version(){return version;}};
  }
  window.BHSolarPhysics={create};
})();
