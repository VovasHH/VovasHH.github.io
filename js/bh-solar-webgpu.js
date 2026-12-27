// WebGPU. Устройство принадлежит сцене ЧД. У каждого холста свои буферы и текстуры.
// Раскладка матрицы и направления осей совпадают с WebGL2. Глубина логарифмическая.
(function () {
  'use strict';
  const base=`
    struct Params {
      view:mat3x3f,
      lens:vec4f,
      box:vec4f,
      centerRad:vec4f,
      lightTilt:vec4f,
      surface:vec4f,
      layers:vec4f,
      air:vec4f,
      detail:vec4f,
      tint:vec4f,
      shadowData:array<vec4f,4>
    }
    @group(0) @binding(0) var<uniform> u:Params;
    struct Vertex {
      @builtin(position) pos:vec4f,
      @location(0) uv:vec2f
    }
    @vertex fn quad(@builtin(vertex_index) i:u32) -> Vertex {
      let p=vec2f(f32(i&1u),f32(i>>1u))*2.0-1.0;
      let uv=u.box.xy+p*u.box.zw;
      return Vertex(vec4f(uv,0.0,1.0),uv);
    }
    fn hash(v:vec3f)->f32{
      var p=fract(v*vec3f(0.1031,0.1030,0.0973));
      p+=vec3f(dot(p,p.yzx+vec3f(33.33)));
      return fract((p.x+p.y)*p.z);
    }
    fn noise3(p:vec3f)->f32{
      let i=floor(p);
      var f=fract(p);
      f=f*f*(vec3f(3.0)-2.0*f);
      let e=vec3f(1.0,0.0,0.0);
      return mix(mix(mix(hash(i),hash(i+e.xyy),f.x),mix(hash(i+e.yxy),hash(i+e.xxy),f.x),f.y),
                 mix(mix(hash(i+e.yyx),hash(i+e.xyx),f.x),mix(hash(i+e.yxx),hash(i+e.xxx),f.x),f.y),f.z);
    }
    fn fb(v:vec3f)->f32{
      var p=v;
      var sum=0.0;
      var amp=0.51;
      for(var i=0;i<6;i++) {sum+=noise3(p)*amp; p=p.yzx*2.08+vec3f(4.3,1.8,9.1); amp*=0.49;}
      return sum;
    }
    fn turn(a:f32)->mat2x2f {
      return mat2x2f(cos(a),sin(a),-sin(a),cos(a));
    }
    ${window.BHWgsl.sky}
    @group(1) @binding(6) var skyFilter:sampler;
    @group(1) @binding(7) var skyImage:texture_2d<f32>;
    @group(1) @binding(8) var skyCube:texture_cube<f32>;

    fn exposeSky(c:vec3f)->vec3f {
      return vec3f(0.005,0.008,0.017)+0.79*pow(aces(c*0.52),vec3f(1.0/2.2));
    }
    @fragment fn bakeSky(v:Vertex)->@location(0) vec4f {
      let n=transpose(u.view)*normalize(vec3f(v.uv/u.lens.xy,1.0));
      return vec4f(exposeSky(skyProc(n,i32(u.lens.z),u.lens.w)),1.0);
    }
    // Эффект накладывается при чтении неба. В кэш он не попадает.
    fn transfer(uv:vec2f, sky:vec3f)->vec4f {
      let f=u.centerRad;
      if(f.x<0.005){return vec4f(sky,1.0);}
      let p=uv*vec2f(f.z,1.0);
      let r=length(p);
      if(r<0.06){return vec4f(sky,1.0);}
      let lane=(atan2(p.y,p.x)/6.2831853+0.5)*f.w;
      let seed=hash(vec3f(floor(lane),2.0,7.0));
      let d=fract(f.y*(0.62+0.45*seed)+hash(vec3f(floor(lane),9.0,1.0))-0.46*log(r));
      let side=abs(fract(lane)-0.25-0.5*seed)*r;
      let line=(1.0-smoothstep(0.0,0.19,side))*(1.0-smoothstep(0.0,0.12*f.x,d));
      let glow=f.x*line*smoothstep(0.06,0.53,r)*(0.14+0.61*seed);
      return vec4f(sky+vec3f(0.59,0.78,1.0)*glow,1.0);
    }
    @fragment fn sharedSky(v:Vertex)->@location(0) vec4f {
      let n=transpose(u.view)*normalize(vec3f(v.uv/u.lens.xy,1.0));
      return transfer(v.uv,exposeSky(textureSample(skyCube,skyFilter,n).rgb));
    }
    @fragment fn cachedSky(v:Vertex)->@location(0) vec4f {
      let ray=u.view*vec3f(v.uv,1.0);
      let uv=vec2f(0.5)+vec2f(0.5,-0.5)*ray.xy/ray.z;
      return transfer(v.uv,textureSample(skyImage,skyFilter,uv).rgb);
    }
    fn project(v:vec3f) -> vec4f {
      let p=u.view*v+vec3f(0,0,1);
      return vec4f(p.xy*u.lens.xy,(0.5+0.016*log2(max(0.0000001,p.z)))*p.z,p.z);
    }
    // У WebGPU нет сглаживания отдельных линий. Рисуем каждый отрезок
    // узкой полоской с плавным краем, без полноэкранного буфера MSAA.
    @vertex fn path(@location(0) a:vec3f,@location(1) b:vec3f,@builtin(vertex_index) i:u32)->Vertex {
      let pa=project(a);
      let pb=project(b);
      if(pa.w<=0.0 || pb.w<=0.0){return Vertex(vec4f(0,0,-1,1),vec2f(0.0));}
      let dir=(pb.xy/pb.w-pa.xy/pa.w)/u.lens.zw;
      let normal=vec2f(-dir.y,dir.x)/max(length(dir),0.00001);
      let p=select(pa,pb,i>=2u);
      let side=2.0*f32(i&1u)-1.0;
      let offset=side*normal*u.lens.zw*p.w;
      return Vertex(vec4f(p.xy+offset,p.zw),vec2f(side,0.0));
    }
    @fragment fn lineColor(v:Vertex)->@location(0) vec4f {
      return vec4f(u.tint.rgb,u.tint.a*(1.0-smoothstep(0.0,1.0,abs(v.uv.x))));
    }
    @vertex fn rock(@location(0) v:vec3f,@builtin(vertex_index) i:u32)->@builtin(position) vec4f {
      let p=project(v);
      let q=vec2f(f32(i&1u),f32(i>>1u))*2.0-1.0;
      return vec4f(p.xy+q*u.lens.zw*p.w,p.zw);
    }
    @fragment fn ink()->@location(0) vec4f { return u.tint; }

    struct Stone {
      @builtin(position) pos:vec4f,
      @location(0) local:vec3f,
      @location(1) normal:vec3f,
      @location(2) light:vec3f,
      @location(3) color:vec3f
    }
    fn orient(p:vec3f,r:vec4f)->vec3f {
      let xz=mat2x2f(r.x,r.y,-r.y,r.x)*p.xz;
      return vec3f(xz.x,mat2x2f(r.z,r.w,-r.w,r.z)*vec2f(p.y,xz.y));
    }
    @vertex fn stoneVS(@location(0) p:vec3f,@location(1) n:vec3f,
        @location(2) center:vec4f,@location(3) rotation:vec4f,@location(4) tone:vec4f)->Stone {
      let stretch=vec3f(tone.w,1.0,1.0/tone.w);
      let offset=orient(p*stretch,rotation)*center.w;
      return Stone(project(center.xyz+offset),p,orient(n/stretch,rotation),
        normalize(-u.tint.xyz-center.xyz),tone.rgb);
    }
    @fragment fn stoneFS(s:Stone)->@location(0) vec4f {
      let lit=pow(max(0.0,dot(normalize(s.normal),s.light)),0.61);
      let grain=0.56+0.52*noise3(s.local*7.0)+0.29*noise3(s.local*43.0);
      return vec4f(s.color*grain*(0.059+lit),1.0);
    }

    @group(1) @binding(0) var wrap:sampler;
    @group(1) @binding(1) var baseTex:texture_2d<f32>;
    @group(1) @binding(2) var auxTex:texture_2d<f32>;
    @group(1) @binding(3) var cloudTex:texture_2d<f32>;
    @group(1) @binding(4) var waterTex:texture_2d<f32>;
    @group(1) @binding(5) var plasmaTex:texture_2d<f32>;
    struct Result { @location(0) color:vec4f, @builtin(frag_depth) depth:f32 }
    fn paint(p:vec3f)->vec3f {
      let kind=i32(u.surface.y);
      let f=fb(p*4.3);
      let fine=fb(p*46.0);
      let k=0.32+0.68*smoothstep(0.23,0.77,0.62*f+0.38*fine);
      if(kind==10){return mix(vec3f(0.44,0.18,0.04),vec3f(1.0,0.87,0.4),smoothstep(0.27,0.64,f));}
      if(kind==11){return vec3f(1.0,0.64,0.24)*(0.55+0.5*f);}
      if(kind==12){return mix(vec3f(0.47,0.37,0.31),vec3f(0.9,0.95,1.0),smoothstep(0.32,0.54,f+0.09*fine));}
      if(kind==3){return mix(vec3f(0.04,0.22,0.49),vec3f(0.37,0.46,0.24),smoothstep(0.5,0.55,f));}
      if(kind==4){return vec3f(0.97,0.5,0.3)*k;}
      if(kind==7 || kind==8){return vec3f(0.26,0.65,0.98)*(0.62+0.4*f);}
      if(kind==5 || kind==6 || kind==2){return vec3f(0.97,0.8,0.61)*(0.84+0.12*sin(32.0*p.y+f*3.0));}
      return vec3f(0.78,0.78,0.79)*k;
    }
    fn coords(p:vec3f)->vec2f {
      return vec2f(0.5+atan2(p.x,p.z+0.0000001)*0.15915494,0.5-asin(clamp(p.y,-1.0,1.0))*0.31830989);
    }
    fn rotateBody(p:vec3f)->vec3f {
      let yz=turn(u.lightTilt.w)*p.yz;
      let xz=turn(-u.surface.x)*vec2f(p.x,yz.y);
      return vec3f(xz.x,yz.x,xz.y);
    }
    // Карта фотосферы, грануляция и отдельные тёмные области вокруг пятен.
    fn photosphere(p:vec3f,mu:f32)->vec3f {
      var st=coords(p);
      var heat=0.59;
      if(u.detail.x>0.0) {
        let flow=textureSampleLevel(plasmaTex,wrap,st,0.0).rgb;
        heat=flow.x;
        st=st+(flow.yz-vec2f(0.5))*0.035;
      }
      let tm=u.detail.y*0.12;
      let cell=fb(p*29.0+vec3f(tm,0.0,-tm));
      let grains=noise3(p*152.0+vec3f(cell*3.4,tm,tm));
      let fine=noise3(p*347.0+vec3f(tm));
      var bright=cell;
      if(u.layers.x>0.0) {
        let mapColor=textureSampleLevel(baseTex,wrap,st+vec2f(cell-0.5,grains-0.5)*0.003,u.surface.z).rgb;
        bright=dot(mapColor,vec3f(0.33,0.61,0.06));
      }
      let spots=smoothstep(0.70,0.84,fb(p*6.7+vec3f(2.1,0.1,1.5))+(cell-0.5)*0.27);
      let temp=0.44+0.67*bright+0.36*(cell-0.5)+0.19*(grains-0.5)+0.1*(fine-0.5)+1.2*(heat-0.59);
      let v=clamp(temp*(0.62+0.38*mu)*(1.0-0.82*spots),0.0,1.3);
      return vec3f(1.0-exp(-v*5.2),smoothstep(0.05,1.0,v),0.04+0.83*smoothstep(0.51,1.18,v));
    }
    // Корона с радиальными волокнами и дугами над активными областями.
    fn corona(p:vec3f,h:f32)->vec4f {
      let dir=rotateBody(p);
      let tm=u.detail.y*0.08;
      var heat=0.56;
      if(u.detail.x>0.0) {heat=textureSampleLevel(plasmaTex,wrap,coords(dir),0.0).r;}
      let glow=0.54*exp(-h*7.0)+0.16*exp(-h*1.65)+0.065*exp(-h*0.74);
      var rays=0.0;
      var loops=0.0;
      if(h<1.6 && u.detail.w>6.0) {
        let warp=noise3(dir*9.0+vec3f(tm,h,-tm));
        let lines=fb(dir*(39.0+warp*5.0)+vec3f(0.0,tm,warp+h*1.4));
        rays=(0.12+lines*lines)*smoothstep(0.22,0.87,warp)*exp(-h*3.1);
        let arc=abs(noise3(dir*16.0+vec3f(h*3.2,0.0,tm))+h*2.7-0.64);
        loops=(1.0-smoothstep(0.008,0.055,arc))*(0.28+lines)*smoothstep(0.37,0.69,warp)*exp(-h*6.0);
      }
      let intensity=glow+(rays+loops)*(0.35+heat*1.35)+0.57*exp(-h*55.0);
      return vec4f(1.0,0.255+0.4*intensity,0.055+0.12*intensity,clamp(intensity,0.0,1.0));
    }
    fn ringProfile(r:f32)->vec4f {
      if(u.layers.y>0.0) {
        let band=textureSampleLevel(auxTex,wrap,vec2f(clamp((r-1.19)/1.13,0.0,1.0),0.5),max(0.0,log2(840.0/u.detail.w)));
        return vec4f(sqrt(band.rgb)*vec3f(1.31,1.23,1.11),band.a);
      }
      var a=smoothstep(1.19,1.35,r)*(1.0-smoothstep(2.27,2.32,r));
      a=a*(1.0-0.94*smoothstep(1.91,1.946,r)*(1.0-smoothstep(2.013,2.036,r)));
      return vec4f(0.91,0.78,0.63,a*(0.68+0.12*sin(102.0*r)+0.06*sin(226.0*r)));
    }
    // Координаты отсчитываются от центра принимающего тела в его радиусах.
    // Видимый диск Солнца задаёт ширину полутени и глубину кольцевого затмения.
    fn daylightFraction(point:vec3f)->f32 {
      var sunlight=1.0;
      if(u.shadowData[0].z<0.5) {return sunlight;}
      var toSun=u.lightTilt.xyz-point*u.shadowData[0].y;
      var axis=normalize(toSun);
      for(var i=1;i<=3;i++) {
        if(f32(i)>u.shadowData[0].z) {break;}
        var delta=u.shadowData[i].xyz-point;
        var z=dot(delta,axis);
        if(z<=0.0) {continue;}
        var sep=length(delta-z*axis);
        var solar=max(0.000001,z*u.shadowData[0].x/length(toSun));
        var r=u.shadowData[i].w;
        var overlap=1.0-smoothstep(abs(r-solar),r+solar,sep);
        // Слабая подсветка от родительской планеты в тени.
        var contrast=0.965-0.10*step(0.5,u.shadowData[0].w);
        sunlight=sunlight*(1.0-contrast*overlap*min(1.0,r*r/(solar*solar)));
      }
      return sunlight;
    }
    fn moonColor(p:vec3f,albedo:vec3f)->vec3f {
      var id=i32(u.shadowData[0].w);
      var grain=noise3(p*37.0);
      var rock=fb(p*7.0);
      var c=albedo;
      if(id>=20) {
        c=vec3f(0.52,0.51,0.49);
        if(id==20) {
          let salt=smoothstep(0.75,0.87,rock+0.16*grain);
          c=mix(c,vec3f(0.93,0.97,1.0),salt);
        }
        if(id==21) { c=mix(vec3f(0.41,0.35,0.32),vec3f(0.9,0.82,0.76),rock); }
        if(id==22) { c=vec3f(0.48,0.5,0.53); }
        if(id==23) { c=vec3f(0.39,0.36,0.34); }
        return c*(0.38+0.84*rock+0.32*grain+0.12*noise3(p*181.0));
      }
      if(id>=15 && id<=19) {
        // У Voyager на севере есть области без покрытия.
        var fill=vec3f(0.23+0.46*rock+0.11*grain);
        c=mix(fill,c,smoothstep(0.05,0.22,albedo.r));
        if(id==19) {c=c*vec3f(1.13,0.94,0.86);}
      }
      if(id==2 || id==3) { c=c*vec3f(1.05,0.93,0.82); }
      if(id==5) {
        var frost=smoothstep(0.11,0.57,c.r+0.23*(rock-0.5));
        c=mix(vec3f(0.18,0.127,0.093),vec3f(0.95,0.94,0.89),frost)*(0.72+0.5*rock);
        c=c+vec3f(0.13*exp(-abs(p.y)*47.0));
      }
      if(id>=6 && id<=8) {
        c=vec3f(0.84,0.76,0.68)*(0.32+0.54*rock+0.13*grain);
        if(id==8) {c=c*vec3f(1.25,1.08,0.89);}
      }
      if(id==9) {
        var vents=smoothstep(0.7,0.8,rock+0.13*grain);
        c=mix(c,vec3f(0.22,0.065,0.017),vents);
      }
      if(id==10 || id==11) {
        var bend=0.017*(rock-0.5);
        var a1=dot(p,vec3f(0.51,0.84,-0.19))+bend+0.03*sin(p.z*6.0);
        var a2=dot(p,vec3f(0.71,-0.29,0.63))-bend+0.07*sin(p.y*4.0);
        var rift=min(abs(fract(a1*2.7)-0.5)/2.7,abs(fract(a2*3.1)-0.5)/3.1);
        var width=clamp(0.86/u.detail.w,0.003,0.04);
        var crack=(1.0-smoothstep(0.0,width+0.004,rift))*(0.24+0.95*rock);
        if(id==10) {
          c=mix(c*vec3f(1.1,1.01,0.9),vec3f(0.35,0.15,0.07),crack*0.69);
        } else {
          c=mix(c*vec3f(0.86,0.94,1.0),vec3f(0.27,0.62,0.79),crack*0.47);
        }
      }
      return c*(0.89+0.14*rock+0.09*grain);
    }
    // Южные струи Энцелада. Ось повёрнута вместе с плоскостью орбиты.
    fn jets(offset:vec3f,dir:vec3f,axis:vec3f)->f32 {
      var south=-axis+dir*dot(axis,dir);
      var projected=length(south);
      if(projected<0.3) {return 0.0;}
      var tangent=south/projected;
      var h=dot(offset,tangent)-0.954;
      if(h<=0.0 || h>0.42) {return 0.0;}
      var side=dot(offset,cross(tangent,dir));
      var ripple=noise3(vec3f(side*41.0,h*19.0-u.detail.y*1.4,u.detail.y*0.17));
      var plume=0.0;
      for(var k=-2;k<=2;k++) {
        var x=side-f32(k)*(0.056+0.24*h);
        var w=0.012+0.105*h;
        plume=plume+exp(-x*x/(w*w));
      }
      return min(0.75,plume*exp(-h*7.0)*(0.54+ripple)*projected)*(1.0-smoothstep(0.21,0.42,h));
    }
    fn material(p:vec3f,n:vec3f,eye:vec3f,daylight:f32,lit:f32)->vec3f {
      var st=coords(p);
      if(i32(u.surface.y)==5 || i32(u.surface.y)==6 || i32(u.surface.y)==7 || i32(u.surface.y)==8 || i32(u.surface.y)==2) {
        // Медленное смещение облачных поясов разных широт.
        st.x=st.x+0.0025*sin(37.0*p.y+u.detail.y*0.14)+0.0013*sin(92.0*p.y-u.detail.y*0.09);
      }
      var c=vec3f(0.0);
      if(u.layers.x>0.0) {
        c=textureSampleLevel(baseTex,wrap,st,u.surface.z).rgb;
        if(i32(u.surface.y)==1 || i32(u.surface.y)==4 || i32(u.surface.y)==9) {
          let grit=fb(p*65.0)-0.5;
          c=c*(1.0+grit*0.16);
        }
      } else {
        c=paint(p);
      }
      if(u.shadowData[0].w>0.0 && u.detail.w>4.0) {c=moonColor(p,c);}
      if(i32(u.surface.y)==3) {
        var cloud=0.0;
        var ocean=0.0;
        let weather=st+vec2f(u.detail.z+0.011*sin(9.0*p.y),0.0);
        if(u.layers.z>0.0) {
          cloud=smoothstep(0.04,0.88,textureSampleLevel(cloudTex,wrap,weather,u.surface.w).r);
          let shadow=textureSampleLevel(cloudTex,wrap,weather+0.0018*rotateBody(u.lightTilt.xyz).xy,u.surface.w).r;
          c=c*(1.0-shadow*0.38);
        }
        if(u.layers.w>0.0) { ocean=textureSampleLevel(waterTex,wrap,st,u.surface.w).r; }
        let gloss=pow(clamp(dot(reflect(-u.lightTilt.xyz,n),eye),0.0,1.0),91.0);
        c=c+vec3f(1.0,0.95,0.86)*ocean*gloss*0.85;
        c=mix(c,vec3f(1.0),cloud*0.94);
        c=c*(0.025+1.18*lit);
        if(u.layers.y>0.0) {
          let night=textureSampleLevel(auxTex,wrap,st,u.surface.w).rgb;
          c=c+night*(1.0-smoothstep(-0.2,0.05,daylight))*(1.0-0.78*cloud)*1.13;
        }
        return c;
      }
      return c*(0.042+lit*1.11);
    }


    // Однократное рассеяние. Интегрируем оптическую толщину вдоль луча камеры
    // и от точки рассеяния к Солнцу. В тени тела прямой свет перекрывается.
    fn scatter(offset:vec3f,dir:vec3f,d:f32,sunAngle:f32)->vec4f {
      let height=u.air.w;
      let outer=1.0+height*7.0;
      let edge=sqrt(max(0.0,outer*outer-d*d));
      var endRay=edge;
      if(d<1.0) { endRay=-sqrt(max(0.0,1.0-d*d)); }
      let stepLen=(edge+endRay)/u.detail.x;
      var optical=0.0;
      var sum=vec3f(0.0);
      let extinction=u.air.rgb*0.117+vec3f(0.021);
      let rayleigh=0.75*(1.0+sunAngle*sunAngle);
      let mie=0.51/pow(max(0.09,1.49-1.4*sunAngle),1.5);
      for(var i=0;i<12;i++){
        if(f32(i)>=u.detail.x) {break;}
        let p=offset+dir*((f32(i)+0.5)*stepLen-edge);
        let mass=exp(-max(0.0,length(p)-1.0)/height)*stepLen/height;
        let along=dot(p,u.lightTilt.xyz);
        let r2=dot(p,p)-along*along;
        if(along>=0.0 || r2>1.0) {
          let ds=(sqrt(max(0.0,outer*outer-r2))-along)/4.0;
          var toward=0.0;
          for(var j=0;j<4;j++){
            let alt=length(p+u.lightTilt.xyz*((f32(j)+0.5)*ds))-1.0;
            toward=toward+exp(-max(0.0,alt)/height)*ds/height;
          }
          let tr=exp(-extinction*(optical+0.5*mass+toward));
          sum=sum+mass*tr*(u.air.rgb*(0.092*rayleigh)+vec3f(0.008*mie));
        }
        optical=optical+mass;
      }
      return vec4f(sum,optical);
    }
    struct Terrain {
      @builtin(position) pos:vec4f,
      @location(0) localPos:vec3f,
      @location(1) worldNormal:vec3f,
      @location(2) cameraPos:vec3f
    }
    fn rotateToWorld(p:vec3f)->vec3f {
      let xz=turn(u.surface.x)*p.xz;
      return vec3f(xz.x,turn(-u.lightTilt.w)*vec2f(p.y,xz.y));
    }
    @vertex fn terrainVS(@location(0) position:vec3f,@location(1) normal:vec3f)->Terrain {
      let c=u.centerRad.xyz+u.view*rotateToWorld(position)*u.centerRad.w;
      return Terrain(vec4f(c.xy*u.lens.xy,0.5*c.z,c.z),position,rotateToWorld(normal),c);
    }
    @fragment fn terrainFS(v:Terrain)->Result {
      let n=normalize(v.worldNormal);
      let eye=transpose(u.view)*normalize(-v.cameraPos);
      let day=dot(n,u.lightTilt.xyz);
      let c=material(normalize(v.localPos),n,eye,day,pow(max(day,0.0),0.61));
      let point=transpose(u.view)*(v.cameraPos-u.centerRad.xyz)/u.centerRad.w;
      return Result(vec4f(c*daylightFraction(point),1.0),clamp(0.5+log2(v.cameraPos.z)*0.016,0.001,0.999));
    }
    @fragment fn sphere(v:Vertex)->Result {
      let ray=normalize(vec3f(v.uv/u.lens.xy,1.0));
      let t=dot(u.centerRad.xyz,ray);
      let off=(t*ray-u.centerRad.xyz)/u.centerRad.w;
      let d=length(off);
      let axis=vec3f(0.0,cos(u.lightTilt.w),-sin(u.lightTilt.w));
      var c=vec3f(0.0);
      var a=0.0;
      var hit=t;
      let aa=max(0.00001,fwidth(d)*0.55);
      let dir=transpose(u.view)*ray;
      let offset=transpose(u.view)*off;
      if(d<1.0+aa && t>0.0) {
        let dz=sqrt(max(0.0,1.0-d*d));
        hit=t-u.centerRad.w*dz;
        let n=normalize(offset-dir*dz);
        let p=rotateBody(n);
        if(i32(u.surface.y)==0) {
          c=photosphere(p,dz);
        } else {
          let day=dot(n,u.lightTilt.xyz);
          var lit=pow(max(0.0,day),0.61);
          if(i32(u.surface.y)==6 && abs(dot(u.lightTilt.xyz,axis))>0.001) {
            let q=-dot(n,axis)/dot(u.lightTilt.xyz,axis);
            if(q>0.0) {lit=lit*(1.0-ringProfile(length(n+u.lightTilt.xyz*q)).a);}
          }
          c=material(p,n,-dir,day,lit);
        }
        a=1.0-smoothstep(1.0-aa,1.0+aa,d);
      }
      if(i32(u.surface.y)==0 && a<1.0) {
        let halo=corona(offset/max(0.00001,d),max(0.0,d-1.0));
        c=mix(halo.rgb,c,a);
        a=max(a,halo.a);
      }
      if(u.shadowData[0].w==11.0 && d>1.0 && u.detail.w>12.0) {
        var plume=jets(offset,dir,axis);
        c=mix(c,vec3f(0.69,0.87,1.0),smoothstep(0.0,0.014,plume));
        a=max(a,plume);
      }
      if(u.air.w>0.0 && d<1.0+u.air.w*7.0) {
        if(u.detail.x>0.0 && u.detail.w>16.0) {
          let s=scatter(offset,dir,d,dot(dir,u.lightTilt.xyz));
          let tr=exp(-(u.air.rgb*0.117+vec3f(0.021))*s.w);
          c=sqrt(max(vec3f(0.0),c*c*tr+s.rgb));
          a=max(a,smoothstep(0.0,0.06,s.w)*smoothstep(0.0,0.002,dot(s.rgb,s.rgb)));
        } else {
          let horizon=exp(-abs(d-1.0)/(u.air.w*3.1+0.018));
          let edgeLight=smoothstep(-0.15,0.65,dot(offset,u.lightTilt.xyz));
          c=c+u.air.rgb*edgeLight*horizon*0.72;
          a=max(a,horizon*edgeLight);
        }
      }
      if(d<1.0 && u.shadowData[0].z>0.0) {
        c=c*daylightFraction(offset-dir*sqrt(max(0.0,1.0-d*d)));
      }
      if(i32(u.surface.y)==6) {
        let denom=dot(dir,axis);
        if(abs(denom)>0.00001) {
          let k=dot(u.centerRad.xyz,u.view*axis)/denom;
          let q=transpose(u.view)*(ray*k-u.centerRad.xyz)/u.centerRad.w;
          let r=length(q);
          if(k>0.0 && (a==0.0 || k<hit) && r>1.19 && r<2.32) {
            let band=ringProfile(r);
            var shade=1.0;
            if(dot(q,u.lightTilt.xyz)<0.0) {shade=smoothstep(0.97,1.04,length(cross(q,u.lightTilt.xyz)));}
            var amount=1.0;
            if(a>0.0) {amount=band.a;}
            c=mix(c,band.rgb*(0.18+0.88*shade),amount);
            a=max(a,band.a);
            hit=k;
          }
        }
      }
      if(a<0.006 || hit<=0.0) {discard;}
      return Result(vec4f(c,a),clamp(0.5+log2(hit*ray.z)*0.016,0.001,0.999));
    }
  `;

  // Формируем цепочку уменьшенных карт один раз, чтобы при отдалении не мерцали
  // береговые линии и облака. Bitmap освобождается сразу после загрузки на GPU.
  const mipCode=`
    @group(0) @binding(0) var tex:texture_2d<f32>;
    @group(0) @binding(1) var smp:sampler;
    @vertex fn vs(@builtin(vertex_index) i:u32)->@builtin(position) vec4f {
      return vec4f(f32(i&1u)*4.0-1.0,f32(i>>1u)*4.0-1.0,0.0,1.0);
    }
    @fragment fn fs(@builtin(position) p:vec4f)->@location(0) vec4f {
      let st=p.xy*2.0/vec2f(textureDimensions(tex));
      return textureSampleLevel(tex,smp,st,0.0);
    }`;
  function create(canvas,device,repaint,onFail) {
    const ctx=canvas.getContext('webgpu');
    if(!ctx) return null;
    const format=navigator.gpu.getPreferredCanvasFormat();
    const depthFormat='depth24plus';
    const stride=Math.max(256,device.limits.minUniformBufferOffsetAlignment);
    let disposed=false;
    const fail=reason=>{if(!disposed) onFail(reason);};
    device.lost.then(info=>fail(info.message||'device lost'));
    device.pushErrorScope('validation');
    try {
      ctx.configure({device,format,alphaMode:'opaque'});
      const module=device.createShaderModule({label:'Solar scene',code:base});
      const mip=device.createShaderModule({label:'Solar texture levels',code:mipCode});
      const mipPipeline=device.createRenderPipeline({
        layout:'auto',vertex:{module:mip,entryPoint:'vs'},
        fragment:{module:mip,entryPoint:'fs',targets:[{format:'rgba8unorm'}]}
      });
      const sampler=device.createSampler({addressModeU:'repeat',magFilter:'linear',
        minFilter:'linear',mipmapFilter:'linear'});
      const globals=device.createBindGroupLayout({entries:[{
        binding:0,visibility:GPUShaderStage.VERTEX|GPUShaderStage.FRAGMENT,
        buffer:{type:'uniform',hasDynamicOffset:true,minBindingSize:256}
      }]});
      const images=device.createBindGroupLayout({entries:[
        {binding:0,visibility:GPUShaderStage.FRAGMENT,sampler:{}},
        ...[1,2,3,4,5].map(binding=>({binding,visibility:GPUShaderStage.FRAGMENT,texture:{}}))
      ]});
      const blend={
        color:{srcFactor:'src-alpha',dstFactor:'one-minus-src-alpha'},
        alpha:{srcFactor:'one',dstFactor:'one-minus-src-alpha'}
      };
      function skyLayout(cube) {
        return device.createBindGroupLayout({entries:[
          {binding:6,visibility:GPUShaderStage.FRAGMENT,sampler:{}},
          {binding:cube?8:7,visibility:GPUShaderStage.FRAGMENT,texture:{viewDimension:cube?'cube':'2d'}}
        ]});
      }
      const sky2D=skyLayout(false), skyCube=skyLayout(true);
      function program(vs,fs,topology,stepMode) {
        const buffers=stepMode?[{arrayStride:12,stepMode,attributes:[
          {shaderLocation:0,format:'float32x3',offset:0}
        ]}]:[];
        if(vs==='path') buffers.push({arrayStride:12,stepMode,attributes:[
          {shaderLocation:1,format:'float32x3',offset:0}
        ]});
        if(vs==='terrainVS' || vs==='stoneVS') buffers.push({arrayStride:24,attributes:[
          {shaderLocation:0,format:'float32x3',offset:0},
          {shaderLocation:1,format:'float32x3',offset:12}
        ]});
        if(vs==='stoneVS') buffers.push({arrayStride:48,stepMode:'instance',
          attributes:[0,1,2].map(i=>({shaderLocation:2+i,format:'float32x4',offset:16*i}))});
        const solid=fs==='sphere'||fs==='terrainFS';
        const extra=solid?images:fs==='cachedSky'?sky2D:fs==='sharedSky'?skyCube:null;
        return device.createRenderPipeline({
          label:'solar '+vs+'/'+fs,
          layout:device.createPipelineLayout({bindGroupLayouts:extra?[globals,extra]:[globals]}),
          vertex:{module,entryPoint:vs,buffers},
          fragment:{module,entryPoint:fs,targets:[{format,blend}]},
          primitive:{topology},
          depthStencil:{format:depthFormat,depthWriteEnabled:solid||fs==='stoneFS',depthCompare:'less-equal'}
        });
      }
      const cachedSky=program('quad','cachedSky','triangle-strip');
      const sharedSky=program('quad','sharedSky','triangle-strip');
      const bakeSky=device.createRenderPipeline({
        label:'Solar sky cache',layout:device.createPipelineLayout({bindGroupLayouts:[globals]}),
        vertex:{module,entryPoint:'quad'},primitive:{topology:'triangle-strip'},
        fragment:{module,entryPoint:'bakeSky',targets:[{format:'rgba8unorm'}]}
      });
      const skySampler=device.createSampler({minFilter:'linear',magFilter:'linear'});
      let backdrop=null,skySource=null,skyGroup=null;
      function bindSky(sky) {
        if(sky.cube) {
          backdrop?.tex.destroy();
          backdrop=null;
        } else if(!backdrop || backdrop.width!==sky.width || backdrop.tex.height!==sky.height) {
          backdrop?.tex.destroy();
          backdrop=texture(sky.width,sky.height);
        }
        const src=sky.cube || backdrop;
        if(skySource!==src) {
          skySource=src;
          skyGroup=device.createBindGroup({layout:sky.cube?skyCube:sky2D,entries:[
            {binding:6,resource:src.sampler||skySampler},
            {binding:sky.cube?8:7,resource:src.view}
          ]});
        }
      }
      const body=program('quad','sphere','triangle-strip');
      const terrain=program('terrainVS','terrainFS','triangle-list');
      const stones=program('stoneVS','stoneFS','triangle-list');
      const geometry=new Map();
      function storeBuffer(array,usage) {
        const buf=device.createBuffer({size:array.byteLength,usage:usage|GPUBufferUsage.COPY_DST});
        device.queue.writeBuffer(buf,0,array);
        return buf;
      }
      function releaseMesh(obj) {
        obj.vertex.destroy();
        obj.index.destroy();
        obj.instances?.destroy();
      }
      function drawMesh(pass,b) {
        let obj=geometry.get(b.id);
        if(!obj || obj.mesh!==b.mesh) {
          if(obj) releaseMesh(obj);
          obj={mesh:b.mesh,vertex:storeBuffer(b.mesh.vertices,GPUBufferUsage.VERTEX),
            index:storeBuffer(b.mesh.indices,GPUBufferUsage.INDEX)};
          geometry.set(b.id,obj);
        }
        if(b.instances) {
          obj.instances ||= device.createBuffer({size:b.instances.byteLength,
            usage:GPUBufferUsage.VERTEX|GPUBufferUsage.COPY_DST});
          device.queue.writeBuffer(obj.instances,0,b.instances.buffer,0,b.count*48);
          pass.setVertexBuffer(1,obj.instances);
        }
        pass.setVertexBuffer(0,obj.vertex);
        pass.setIndexBuffer(obj.index,'uint16');
        pass.drawIndexed(b.mesh.indices.length,b.instances?b.count:1);
      }
      const orbit=program('path','lineColor','triangle-strip','instance');
      const rocks=program('rock','ink','triangle-strip','instance');
      const values=new Float32Array(80*stride/4);
      const uniforms=device.createBuffer({size:values.byteLength,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
      const shared=device.createBindGroup({layout:globals,entries:[
        {binding:0,resource:{buffer:uniforms,size:256}}
      ]});
      const points=new Float32Array(3*18000);
      const vertices=device.createBuffer({size:points.byteLength,usage:GPUBufferUsage.VERTEX|GPUBufferUsage.COPY_DST});
      function texture(width,height,mipLevelCount=1) {
        const tex=device.createTexture({
          size:[width,height],format:'rgba8unorm',mipLevelCount,
          usage:GPUTextureUsage.COPY_DST|GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.RENDER_ATTACHMENT
        });
        return {tex,view:tex.createView(),width};
      }
      function target(view) {
        return {view,clearValue:[0,0,0,1],loadOp:'clear',storeOp:'store'};
      }
      function upload(bitmap) {
        const {width,height}=bitmap;
        const levels=1+Math.floor(Math.log2(Math.min(width,height)));
        const item=texture(width,height,levels);
        device.queue.copyExternalImageToTexture({source:bitmap},{texture:item.tex},[width,height]);
        const enc=device.createCommandEncoder();
        const level=i=>item.tex.createView({baseMipLevel:i,mipLevelCount:1});
        let prev=level(0);
        for(let i=1;i<levels;i++) {
          const next=level(i);
          const pass=enc.beginRenderPass({colorAttachments:[target(next)]});
          pass.setPipeline(mipPipeline);
          pass.setBindGroup(0,device.createBindGroup({layout:mipPipeline.getBindGroupLayout(0),entries:[
            {binding:0,resource:prev},{binding:1,resource:sampler}
          ]}));
          pass.draw(3);
          pass.end();
          prev=next;
        }
        device.queue.submit([enc.finish()]);
        return item;
      }
      const empty=texture(1,1);
      const maps=window.BHSolarTextures.create(upload,item=>item.tex.destroy(),repaint,device.limits.maxTextureDimension2D);
      const groups=new WeakMap();
      function bindTextures(b,list) {
        const old=groups.get(b);
        if(old && list.every((val,i)=>old.list[i]===val)) return old.group;
        const group=device.createBindGroup({layout:images,entries:[
          {binding:0,resource:sampler},
          ...list.map((img,i)=>({binding:i+1,resource:(img||empty).view}))
        ]});
        groups.set(b,{group,list});
        return group;
      }
      let depth=null,field=null,lastStep=-1;
      function draw(frame) {
        if(disposed) return;
        const {matrix,lens,width,height,bodies,lines,dpr,plasma}=frame;
        maps.prepare(frame);
        if(plasma && lastStep!==plasma.version) {
          field ||= texture(plasma.width,plasma.height);
          device.queue.writeTexture({texture:field.tex},plasma.pixels,
            {bytesPerRow:plasma.width*4},[plasma.width,plasma.height]);
          lastStep=plasma.version;
        }
        if(!depth || depth.width!==canvas.width || depth.height!==canvas.height) {
          depth?.destroy();
          depth=device.createTexture({size:[canvas.width,canvas.height],format:depthFormat,
            usage:GPUTextureUsage.RENDER_ATTACHMENT});
        }
        const encoder=device.createCommandEncoder();
        let index=0,used=0;
        function slot(drawPass=pass,view=matrix,projection=lens) {
          const offset=index++*stride;
          const i=offset/4;
          for(let k=0;k<3;k++) {
            for(let j=0;j<3;j++) values[i+4*k+j]=view[3*k+j];
          }
          values.set(projection,i+12);
          drawPass.setBindGroup(0,shared,[offset]);
          return i;
        }
        const sky=frame.sky;
        bindSky(sky);
        if(sky.refresh) {
          const bake=encoder.beginRenderPass({colorAttachments:[target(backdrop.view)]});
          bake.setPipeline(bakeSky);
          const i=slot(bake,sky.view,sky.lens);
          values.set([sky.octaves,sky.detail,0,0,1,1],i+14);
          bake.draw(4);
          bake.end();
        }
        const pass=encoder.beginRenderPass({
          colorAttachments:[target(ctx.getCurrentTexture().createView())],
          depthStencilAttachment:{view:depth.createView(),depthLoadOp:'clear',depthClearValue:1,depthStoreOp:'discard'}
        });
        pass.setPipeline(sky.cube?sharedSky:cachedSky);
        const skySlot=slot(pass,sky.warp||sky.view,sky.lens);
        values.set([0,0,1,1],skySlot+16);
        values.set([frame.cruise,frame.phase,width/height,frame.mobile?128:256],skySlot+20);
        pass.setBindGroup(1,skyGroup);
        pass.draw(4);
        for(const item of lines) {
          const start=used;
          points.set(item.xyz,start);
          used+=item.xyz.length;
          pass.setPipeline(item.size?rocks:orbit);
          const i=slot();
          values.set(item.tint,i+44);
          if(item.size) {
            values[i+14]=item.size/width;
            values[i+15]=item.size/height;
          } else {
            values[i+14]=2/width;
            values[i+15]=2/height;
            points.set(item.xyz.subarray(0,3),used);
            used+=3;
            pass.setVertexBuffer(1,vertices,(start+3)*4,item.xyz.byteLength);
          }
          pass.setVertexBuffer(0,vertices,start*4,(used-start)*4);
          pass.draw(4,item.xyz.length/3);
        }
        if(frame.rocks?.some(g=>g.count)) {
          pass.setPipeline(stones);
          values.set(frame.origin.map(v=>v/frame.distance),slot()+44);
          for(const group of frame.rocks) if(group.count) drawMesh(pass,group);
        }
        for(const b of bodies) {
          if(!b.visible || b.px<0.26) continue;
          const list=maps.forBody(b), px=b.px*dpr;
          pass.setPipeline(b.mesh?terrain:body);
          const i=slot();
          values.set(b.shadow,i+48);
          values.set(b.box,i+16);
          values.set(b.v,i+20); values[i+23]=b.rad;
          values.set(b.light,i+24); values[i+27]=b.tilt;
          values.set([b.spin,b.type,Math.max(0,Math.log2((list[0]?.width||1)/(6.28*px))),
            Math.max(0,Math.log2(2048/(6.28*px)))],i+28);
          values.set(list.map(tex=>tex?1:0),i+32);
          values.set(b.air||[0,0,0,0],i+36);
          values.set([frame.physics?frame.steps:0,frame.activity,frame.clouds,px],i+40);
          list.push(b.type===0?field:null);
          pass.setBindGroup(1,bindTextures(b,list));
          if(b.mesh) drawMesh(pass,b);
          else pass.draw(4);
        }
        pass.end();
        device.queue.writeBuffer(uniforms,0,values.buffer,0,index*stride);
        if(used) device.queue.writeBuffer(vertices,0,points.buffer,0,used*4);
        device.queue.submit([encoder.finish()]);
      }
      function dispose() {
        disposed=true;
        maps.dispose();
        for(const mesh of geometry.values()) releaseMesh(mesh);
        empty.tex.destroy(); field?.tex.destroy();
        backdrop?.tex.destroy();
        depth?.destroy(); vertices.destroy(); uniforms.destroy();
        ctx.unconfigure();
      }
      return {draw,mode:'WebGPU',report:maps.report,dispose};
    } finally {
      device.popErrorScope().then(error=>{if(error) fail(error.message);});
    }
  }
  window.BHSolarGPU={create};
})();
