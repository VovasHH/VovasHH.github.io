// WebGL2. Луч пересекает сферу и плоскость колец в координатах камеры.
// Положение относительно цели считается в double до передачи на GPU.
(function () {
  'use strict';
  const quad = `#version 300 es
    uniform vec4 box;
    out vec2 uv;
    void main() {
      vec2 p=vec2(gl_VertexID & 1, gl_VertexID >> 1)*2.-1.;
      uv=box.xy+p*box.zw;
      gl_Position=vec4(uv,0.,1.);
    }`;
  const header = `#version 300 es
    precision highp float;
    in vec2 uv;
    out vec4 color;
    uniform mat3 view;
    uniform vec2 lens;
    float hash(vec3 p) {
      p=fract(p*vec3(.1031,.1030,.0973));
      p+=dot(p,p.yzx+33.33);
      return fract((p.x+p.y)*p.z);
    }
    float noise3(vec3 p) {
      vec3 i=floor(p),f=fract(p);
      f=f*f*(3.-2.*f);
      vec3 e=vec3(1.,0.,0.);
      return mix(mix(mix(hash(i),hash(i+e.xyy),f.x),mix(hash(i+e.yxy),hash(i+e.xxy),f.x),f.y),
                 mix(mix(hash(i+e.yyx),hash(i+e.xyx),f.x),mix(hash(i+e.yxx),hash(i+e.xxx),f.x),f.y),f.z);
    }
    float fb(vec3 p) {
      float sum=0.,amp=.51;
      for(int i=0;i<6;i++) {sum+=noise3(p)*amp; p=p.yzx*2.08+vec3(4.3,1.8,9.1); amp*=.49;}
      return sum;
    }
    mat2 turn(float a){float c=cos(a),s=sin(a);return mat2(c,s,-s,c);}
  `;
  const bakeSky=header+window.BHGlsl.sky+`
    uniform int octaves;
    uniform float extra;
    void main() {
      vec3 n=transpose(view)*normalize(vec3(uv/lens,1.0));
      vec3 c=skyProc(n,octaves,extra);
      color=vec4(vec3(.005,.008,.017)+.79*pow(aces(c*.52),vec3(1./2.2)),1.);
    }`;
  const cachedSky=header+`
    uniform sampler2D backdrop;
    void main() {
      vec3 ray=view*vec3(uv,1.);
      color=texture(backdrop,vec2(.5)+.5*ray.xy/ray.z);
    }`;
  const surface=header+`
    uniform vec3 center, light;
    uniform float radius, spin, tilt;
    uniform int kind;
    uniform vec4 shadowData[4];
    uniform vec4 layers, air, detail;
    uniform float lodMain, lodExtra;
    uniform sampler2D baseTex, auxTex, cloudTex, waterTex, plasmaTex;
    vec3 paint(vec3 p) {
      float f=fb(p*4.3);
      float fine=fb(p*46.);
      float lat=p.y;
      if(kind==0){
        float cells=fb(p*18.+f*3.);
        return mix(vec3(1.,.29,.032),vec3(1.,.99,.64),smoothstep(.19,.83,.47*cells+.23*f+.30*fine));
      }
      if(kind==3){
        float land=fb(p*2.58+vec3(.6,5.3,3.8))+.09*(fine-.5);
        vec3 ocean=mix(vec3(.016,.09,.24),vec3(.06,.45,.67),smoothstep(.29,.55,land));
        vec3 soil=mix(vec3(.074,.262,.132),vec3(.75,.57,.32),smoothstep(.44,.67,f+.12*abs(lat)));
        vec3 earth=mix(ocean,soil,smoothstep(.525,.54,land));
        earth=mix(earth,vec3(.89,.97,1.),smoothstep(.91,.97,abs(lat)+.13*(f-.5)));
        float clouds=fb(p*7.5+vec3(f*2.,sin(lat*9.),0.));
        return mix(earth,vec3(.97,.985,1.),smoothstep(.51,.73,clouds)*.94);
      }
      if(kind>=5 && kind<=8 || kind==2 || kind==11){
        float w=lat+.028*(f-.5)+.011*(fine-.5)+.006*sin(lat*27.+p.x*5.);
        float bands=.52+.22*sin(32.*w)+.105*sin(71.*w+f)+.09*sin(w*157.)+.19*(fine-.5);
        if(kind==5){
          vec3 b=mix(vec3(.49,.227,.122),vec3(1.,.91,.76),smoothstep(.21,.76,bands));
          float d=length((p.xy-vec2(.21,-.35))*vec2(4.7,11.));
          if(p.z>0.) b=mix(b,mix(vec3(.75,.245,.102),vec3(1.,.74,.47),.5+.45*sin(d*12.+f*3.)),1.-smoothstep(.65,1.1,d+.23*(fine-.5)));
          return b;
        }
        if(kind==6) return mix(vec3(.7,.47,.256),vec3(1.,.92,.736),bands);
        if(kind==7) return mix(vec3(.26,.65,.71),vec3(.72,.93,.97),.33*bands+.42*abs(lat)+f*.24);
        if(kind==8) return mix(vec3(.047,.16,.54),vec3(.34,.66,1.),.6*bands+.35*f);
        if(kind==11) return mix(vec3(.68,.31,.053),vec3(1.,.74,.24),.4*bands+.6*f);
        return mix(vec3(.62,.32,.11),vec3(1.,.927,.693),.78*f+.22*bands);
      }
      if(kind==4){
        vec3 m=mix(vec3(.24,.105,.068),vec3(.94,.48,.25),smoothstep(.28,.65,.8*f+.2*fine));
        return mix(m,vec3(.97,.81,.65),smoothstep(.93,.985,abs(lat)+.094*(fine-.5)));
      }
      if(kind==10) return mix(vec3(.44,.18,.04),vec3(1.,.87,.4),smoothstep(.27,.64,f));
      if(kind==12) return mix(vec3(.47,.37,.31),vec3(.9,.95,1.),smoothstep(.32,.54,f+.09*fine));
      vec3 rock=kind==1?vec3(.79,.72,.63):vec3(.78,.78,.79);
      return rock*(.25+.75*smoothstep(.23,.77,.62*f+.38*fine));
    }

    vec2 coords(vec3 p) {
      return vec2(0.5+atan(p.x,p.z+0.0000001)*0.15915494,0.5-asin(clamp(p.y,-1.0,1.0))*0.31830989);
    }
    vec3 rotateBody(vec3 p) {
      vec2 yz=turn(tilt)*p.yz;
      vec2 xz=turn(-spin)*vec2(p.x,yz.y);
      return vec3(xz.x,yz.x,xz.y);
    }
    // Карта фотосферы, грануляция и отдельные тёмные области вокруг пятен.
    vec3 photosphere(vec3 p,float mu) {
      vec2 st=coords(p);
      float heat=0.59;
      if(detail.x>0.0) {
        vec3 flow=textureLod(plasmaTex,st,0.0).rgb;
        heat=flow.x;
        st=st+(flow.yz-vec2(0.5))*0.035;
      }
      float tm=detail.y*0.12;
      float cell=fb(p*29.0+vec3(tm,0.0,-tm));
      float grains=noise3(p*152.0+vec3(cell*3.4,tm,tm));
      float fine=noise3(p*347.0+vec3(tm));
      float bright=cell;
      if(layers.x>0.0) {
        vec3 mapColor=textureLod(baseTex,st+vec2(cell-0.5,grains-0.5)*0.003,lodMain).rgb;
        bright=dot(mapColor,vec3(0.33,0.61,0.06));
      }
      float spots=smoothstep(0.70,0.84,fb(p*6.7+vec3(2.1,0.1,1.5))+(cell-0.5)*0.27);
      float temp=0.44+0.67*bright+0.36*(cell-0.5)+0.19*(grains-0.5)+0.1*(fine-0.5)+1.2*(heat-0.59);
      float v=clamp(temp*(0.62+0.38*mu)*(1.0-0.82*spots),0.0,1.3);
      return vec3(1.0-exp(-v*5.2),smoothstep(0.05,1.0,v),0.04+0.83*smoothstep(0.51,1.18,v));
    }
    // Корона с радиальными волокнами и дугами над активными областями.
    vec4 corona(vec3 p,float h) {
      vec3 dir=rotateBody(p);
      float tm=detail.y*0.08;
      float heat=0.56;
      if(detail.x>0.0) {heat=textureLod(plasmaTex,coords(dir),0.0).r;}
      float glow=0.54*exp(-h*7.0)+0.16*exp(-h*1.65)+0.065*exp(-h*0.74);
      float rays=0.0;
      float loops=0.0;
      if(h<1.6 && detail.w>6.0) {
        float warp=noise3(dir*9.0+vec3(tm,h,-tm));
        float lines=fb(dir*(39.0+warp*5.0)+vec3(0.0,tm,warp+h*1.4));
        rays=(0.12+lines*lines)*smoothstep(0.22,0.87,warp)*exp(-h*3.1);
        float arc=abs(noise3(dir*16.0+vec3(h*3.2,0.0,tm))+h*2.7-0.64);
        loops=(1.0-smoothstep(0.008,0.055,arc))*(0.28+lines)*smoothstep(0.37,0.69,warp)*exp(-h*6.0);
      }
      float intensity=glow+(rays+loops)*(0.35+heat*1.35)+0.57*exp(-h*55.0);
      return vec4(1.0,0.255+0.4*intensity,0.055+0.12*intensity,clamp(intensity,0.0,1.0));
    }
    vec4 ringProfile(float r) {
      if(layers.y>0.0) {
        vec4 band=textureLod(auxTex,vec2(clamp((r-1.19)/1.13,0.0,1.0),0.5),max(0.0,log2(840.0/detail.w)));
        return vec4(sqrt(band.rgb)*vec3(1.31,1.23,1.11),band.a);
      }
      float a=smoothstep(1.19,1.35,r)*(1.0-smoothstep(2.27,2.32,r));
      a=a*(1.0-0.94*smoothstep(1.91,1.946,r)*(1.0-smoothstep(2.013,2.036,r)));
      return vec4(0.91,0.78,0.63,a*(0.68+0.12*sin(102.0*r)+0.06*sin(226.0*r)));
    }
    // Координаты отсчитываются от центра принимающего тела в его радиусах.
    // Видимый диск Солнца задаёт ширину полутени и глубину кольцевого затмения.
    float daylightFraction(vec3 point) {
      float sunlight=1.0;
      if(shadowData[0].z<0.5) {return sunlight;}
      vec3 toSun=light-point*shadowData[0].y;
      vec3 axis=normalize(toSun);
      for(int i=1;i<=3;i++) {
        if(float(i)>shadowData[0].z) {break;}
        vec3 delta=shadowData[i].xyz-point;
        float z=dot(delta,axis);
        if(z<=0.0) {continue;}
        float sep=length(delta-z*axis);
        float solar=max(0.000001,z*shadowData[0].x/length(toSun));
        float r=shadowData[i].w;
        float overlap=1.0-smoothstep(abs(r-solar),r+solar,sep);
        // Слабая подсветка от родительской планеты в тени.
        float contrast=0.965-0.10*step(0.5,shadowData[0].w);
        sunlight=sunlight*(1.0-contrast*overlap*min(1.0,r*r/(solar*solar)));
      }
      return sunlight;
    }
    vec3 moonColor(vec3 p,vec3 albedo) {
      int id=int(shadowData[0].w);
      float grain=noise3(p*37.0);
      float rock=fb(p*7.0);
      vec3 c=albedo;
      if(id>=20) {
        c=vec3(0.52,0.51,0.49);
        if(id==20) {
          float salt=smoothstep(0.75,0.87,rock+0.16*grain);
          c=mix(c,vec3(0.93,0.97,1.0),salt);
        }
        if(id==21) { c=mix(vec3(0.41,0.35,0.32),vec3(0.9,0.82,0.76),rock); }
        if(id==22) { c=vec3(0.48,0.5,0.53); }
        if(id==23) { c=vec3(0.39,0.36,0.34); }
        return c*(0.38+0.84*rock+0.32*grain+0.12*noise3(p*181.0));
      }
      if(id>=15 && id<=19) {
        // У Voyager на севере есть области без покрытия.
        vec3 fill=vec3(0.23+0.46*rock+0.11*grain);
        c=mix(fill,c,smoothstep(0.05,0.22,albedo.r));
        if(id==19) {c=c*vec3(1.13,0.94,0.86);}
      }
      if(id==2 || id==3) { c=c*vec3(1.05,0.93,0.82); }
      if(id==5) {
        float frost=smoothstep(0.11,0.57,c.r+0.23*(rock-0.5));
        c=mix(vec3(0.18,0.127,0.093),vec3(0.95,0.94,0.89),frost)*(0.72+0.5*rock);
        c=c+vec3(0.13*exp(-abs(p.y)*47.0));
      }
      if(id>=6 && id<=8) {
        c=vec3(0.84,0.76,0.68)*(0.32+0.54*rock+0.13*grain);
        if(id==8) {c=c*vec3(1.25,1.08,0.89);}
      }
      if(id==9) {
        float vents=smoothstep(0.7,0.8,rock+0.13*grain);
        c=mix(c,vec3(0.22,0.065,0.017),vents);
      }
      if(id==10 || id==11) {
        float bend=0.017*(rock-0.5);
        float a1=dot(p,vec3(0.51,0.84,-0.19))+bend+0.03*sin(p.z*6.0);
        float a2=dot(p,vec3(0.71,-0.29,0.63))-bend+0.07*sin(p.y*4.0);
        float rift=min(abs(fract(a1*2.7)-0.5)/2.7,abs(fract(a2*3.1)-0.5)/3.1);
        float width=clamp(0.86/detail.w,0.003,0.04);
        float crack=(1.0-smoothstep(0.0,width+0.004,rift))*(0.24+0.95*rock);
        if(id==10) {
          c=mix(c*vec3(1.1,1.01,0.9),vec3(0.35,0.15,0.07),crack*0.69);
        } else {
          c=mix(c*vec3(0.86,0.94,1.0),vec3(0.27,0.62,0.79),crack*0.47);
        }
      }
      return c*(0.89+0.14*rock+0.09*grain);
    }
    // Южные струи Энцелада. Ось повёрнута вместе с плоскостью орбиты.
    float jets(vec3 offset,vec3 dir,vec3 axis) {
      vec3 south=-axis+dir*dot(axis,dir);
      float projected=length(south);
      if(projected<0.3) {return 0.0;}
      vec3 tangent=south/projected;
      float h=dot(offset,tangent)-0.954;
      if(h<=0.0 || h>0.42) {return 0.0;}
      float side=dot(offset,cross(tangent,dir));
      float ripple=noise3(vec3(side*41.0,h*19.0-detail.y*1.4,detail.y*0.17));
      float plume=0.0;
      for(int k=-2;k<=2;k++) {
        float x=side-float(k)*(0.056+0.24*h);
        float w=0.012+0.105*h;
        plume=plume+exp(-x*x/(w*w));
      }
      return min(0.75,plume*exp(-h*7.0)*(0.54+ripple)*projected)*(1.0-smoothstep(0.21,0.42,h));
    }
    vec3 material(vec3 p,vec3 n,vec3 eye,float daylight,float lit) {
      vec2 st=coords(p);
      if(kind==5 || kind==6 || kind==7 || kind==8 || kind==2) {
        // Медленное смещение облачных поясов разных широт.
        st.x=st.x+0.0025*sin(37.0*p.y+detail.y*0.14)+0.0013*sin(92.0*p.y-detail.y*0.09);
      }
      vec3 c=vec3(0.0);
      if(layers.x>0.0) {
        c=textureLod(baseTex,st,lodMain).rgb;
        if(kind==1 || kind==4 || kind==9) {
          float grit=fb(p*65.0)-0.5;
          c=c*(1.0+grit*0.16);
        }
      } else {
        c=paint(p);
      }
      if(shadowData[0].w>0.0 && detail.w>4.0) {c=moonColor(p,c);}
      if(kind==3) {
        float cloud=0.0;
        float ocean=0.0;
        vec2 weather=st+vec2(detail.z+0.011*sin(9.0*p.y),0.0);
        if(layers.z>0.0) {
          cloud=smoothstep(0.04,0.88,textureLod(cloudTex,weather,lodExtra).r);
          float shadow=textureLod(cloudTex,weather+0.0018*rotateBody(light).xy,lodExtra).r;
          c=c*(1.0-shadow*0.38);
        }
        if(layers.w>0.0) { ocean=textureLod(waterTex,st,lodExtra).r; }
        float gloss=pow(clamp(dot(reflect(-light,n),eye),0.0,1.0),91.0);
        c=c+vec3(1.0,0.95,0.86)*ocean*gloss*0.85;
        c=mix(c,vec3(1.0),cloud*0.94);
        c=c*(0.025+1.18*lit);
        if(layers.y>0.0) {
          vec3 night=textureLod(auxTex,st,lodExtra).rgb;
          c=c+night*(1.0-smoothstep(-0.2,0.05,daylight))*(1.0-0.78*cloud)*1.13;
        }
        return c;
      }
      return c*(0.042+lit*1.11);
    }

    // Однократное рассеяние. Интегрируем оптическую толщину вдоль луча камеры
    // и от точки рассеяния к Солнцу. В тени тела прямой свет перекрывается.
    vec4 scatter(vec3 offset,vec3 dir,float d,float sunAngle) {
      float height=air.w;
      float outer=1.0+height*7.0;
      float edge=sqrt(max(0.0,outer*outer-d*d));
      float endRay=edge;
      if(d<1.0) { endRay=-sqrt(max(0.0,1.0-d*d)); }
      float stepLen=(edge+endRay)/detail.x;
      float optical=0.0;
      vec3 sum=vec3(0.0);
      vec3 extinction=air.rgb*0.117+vec3(0.021);
      float rayleigh=0.75*(1.0+sunAngle*sunAngle);
      float mie=0.51/pow(max(0.09,1.49-1.4*sunAngle),1.5);
      for(int i=0;i<12;i++){
        if(float(i)>=detail.x) {break;}
        vec3 p=offset+dir*((float(i)+0.5)*stepLen-edge);
        float mass=exp(-max(0.0,length(p)-1.0)/height)*stepLen/height;
        float along=dot(p,light);
        float r2=dot(p,p)-along*along;
        if(along>=0.0 || r2>1.0) {
          float ds=(sqrt(max(0.0,outer*outer-r2))-along)/4.0;
          float toward=0.0;
          for(int j=0;j<4;j++){
            float alt=length(p+light*((float(j)+0.5)*ds))-1.0;
            toward=toward+exp(-max(0.0,alt)/height)*ds/height;
          }
          vec3 tr=exp(-extinction*(optical+0.5*mass+toward));
          sum=sum+mass*tr*(air.rgb*(0.092*rayleigh)+vec3(0.008*mie));
        }
        optical=optical+mass;
      }
      return vec4(sum,optical);
    }
    void main(){
      vec3 ray=normalize(vec3(uv/lens,1.0));
      float t=dot(center,ray);
      vec3 off=(t*ray-center)/radius;
      float d=length(off);
      vec3 axis=vec3(0.0,cos(tilt),-sin(tilt));
      vec3 c=vec3(0.0);
      float a=0.0;
      float hit=t;
      float aa=max(0.00001,fwidth(d)*0.55);
      vec3 dir=transpose(view)*ray;
      vec3 offset=transpose(view)*off;
      if(d<1.0+aa && t>0.0) {
        float dz=sqrt(max(0.0,1.0-d*d));
        hit=t-radius*dz;
        vec3 n=normalize(offset-dir*dz);
        vec3 p=rotateBody(n);
        if(kind==0) {
          c=photosphere(p,dz);
        } else {
          float day=dot(n,light);
          float lit=pow(max(0.0,day),0.61);
          if(kind==6 && abs(dot(light,axis))>0.001) {
            float q=-dot(n,axis)/dot(light,axis);
            if(q>0.0) {lit=lit*(1.0-ringProfile(length(n+light*q)).a);}
          }
          c=material(p,n,-dir,day,lit);
        }
        a=1.0-smoothstep(1.0-aa,1.0+aa,d);
      }
      if(kind==0 && a<1.0) {
        vec4 halo=corona(offset/max(0.00001,d),max(0.0,d-1.0));
        c=mix(halo.rgb,c,a);
        a=max(a,halo.a);
      }
      if(shadowData[0].w==11.0 && d>1.0 && detail.w>12.0) {
        float plume=jets(offset,dir,axis);
        c=mix(c,vec3(0.69,0.87,1.0),smoothstep(0.0,0.014,plume));
        a=max(a,plume);
      }
      if(air.w>0.0 && d<1.0+air.w*7.0) {
        if(detail.x>0.0 && detail.w>16.0) {
          vec4 s=scatter(offset,dir,d,dot(dir,light));
          vec3 tr=exp(-(air.rgb*0.117+vec3(0.021))*s.w);
          c=sqrt(max(vec3(0.0),c*c*tr+s.rgb));
          a=max(a,smoothstep(0.0,0.06,s.w)*smoothstep(0.0,0.002,dot(s.rgb,s.rgb)));
        } else {
          float horizon=exp(-abs(d-1.0)/(air.w*3.1+0.018));
          float edgeLight=smoothstep(-0.15,0.65,dot(offset,light));
          c=c+air.rgb*edgeLight*horizon*0.72;
          a=max(a,horizon*edgeLight);
        }
      }
      if(d<1.0 && shadowData[0].z>0.0) {
        c=c*daylightFraction(offset-dir*sqrt(max(0.0,1.0-d*d)));
      }
      if(kind==6) {
        float denom=dot(dir,axis);
        if(abs(denom)>0.00001) {
          float k=dot(center,view*axis)/denom;
          vec3 q=transpose(view)*(ray*k-center)/radius;
          float r=length(q);
          if(k>0.0 && (a==0.0 || k<hit) && r>1.19 && r<2.32) {
            vec4 band=ringProfile(r);
            float shade=1.0;
            if(dot(q,light)<0.0) {shade=smoothstep(0.97,1.04,length(cross(q,light)));}
            float amount=1.0;
            if(a>0.0) {amount=band.a;}
            c=mix(c,band.rgb*(0.18+0.88*shade),amount);
            a=max(a,band.a);
            hit=k;
          }
        }
      }
      if(a<0.006 || hit<=0.0) {discard;}
      gl_FragDepth=clamp(.5+log2(hit*ray.z)*.016,.001,.999);
      color=vec4(c,a);
    }`;

  const paths = `#version 300 es
    layout(location=0) in vec3 position;
    uniform mat3 view;
    uniform vec2 lens;
    uniform float pointSize;
    void main(){
      vec3 p=view*position; p.z+=1.;
      gl_Position=vec4(p.xy*lens,.032*log2(max(.0000001,p.z))*p.z,p.z);
      gl_PointSize=pointSize;
    }`;
  const lineColor = `#version 300 es
    precision highp float;
    uniform vec4 tint;
    out vec4 color;
    void main(){color=tint;}`;

  const stoneVS=`#version 300 es
    layout(location=0) in vec3 position;
    layout(location=1) in vec3 normal;
    layout(location=2) in vec4 center;
    layout(location=3) in vec4 rotation;
    layout(location=4) in vec4 tone;
    uniform mat3 view;
    uniform vec3 origin;
    uniform vec2 lens;
    out vec3 localPos,worldNormal,light,albedo;
    vec3 orient(vec3 p) {
      vec4 r=rotation;
      vec2 xz=mat2(r.x,r.y,-r.y,r.x)*p.xz;
      return vec3(xz.x,mat2(r.z,r.w,-r.w,r.z)*vec2(p.y,xz.y));
    }
    void main() {
      vec3 stretch=vec3(tone.w,1.0,1.0/tone.w);
      vec3 offset=orient(position*stretch)*center.w;
      vec3 p=view*(center.xyz+offset)+vec3(0,0,1);
      gl_Position=vec4(p.xy*lens,0.032*log2(max(0.0000001,p.z))*p.z,p.z);
      localPos=position;
      worldNormal=orient(normal/stretch);
      light=normalize(-origin-center.xyz);
      albedo=tone.rgb;
    }`;
  const stoneFS=header+`
    in vec3 localPos,worldNormal,light,albedo;
    void main() {
      float lit=pow(max(0.0,dot(normalize(worldNormal),light)),0.61);
      float grain=0.56+0.52*noise3(localPos*7.0)+0.29*noise3(localPos*43.0);
      color=vec4(albedo*grain*(0.059+lit),1.0);
    }`;
  function create(canvas,repaint) {
    const gl=canvas.getContext('webgl2',{alpha:false, antialias:true, preserveDrawingBuffer:false});
  const terrainVS=`#version 300 es
    layout(location=0) in vec3 position;
    layout(location=1) in vec3 normal;
    uniform mat3 view;
    uniform vec3 center;
    uniform vec2 lens;
    uniform float spin,tilt,radius;
    out vec3 localPos,worldNormal,cameraPos;
    vec3 rotateToWorld(vec3 p) {
      float c=cos(spin),s=sin(spin);
      vec3 q=vec3(c*p.x-s*p.z,p.y,s*p.x+c*p.z);
      return vec3(q.x,cos(tilt)*q.y+sin(tilt)*q.z,cos(tilt)*q.z-sin(tilt)*q.y);
    }
    void main() {
      localPos=position;
      worldNormal=rotateToWorld(normal);
      cameraPos=center+view*rotateToWorld(position)*radius;
      gl_Position=vec4(cameraPos.xy*lens,0.0,cameraPos.z);
    }`;
  const terrainFS=surface.slice(0,surface.lastIndexOf('void main()'))+`
    in vec3 localPos,worldNormal,cameraPos;
    void main() {
      vec3 n=normalize(worldNormal);
      vec3 eye=transpose(view)*normalize(-cameraPos);
      float day=dot(n,light);
      vec3 c=material(normalize(localPos),n,eye,day,pow(max(day,0.0),0.61));
      vec3 point=transpose(view)*(cameraPos-center)/radius;
      c=c*daylightFraction(point);
      gl_FragDepth=clamp(0.5+log2(cameraPos.z)*0.016,0.001,0.999);
      color=vec4(c,1.0);
    }`;
    if (!gl) return null;
    function compile(type,src) {
      const s=gl.createShader(type);
      gl.shaderSource(s,src); gl.compileShader(s);
      if (!gl.getShaderParameter(s,gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(s));
      return s;
    }
    function program(vs,fs) {
      const p=gl.createProgram();
      for (const [type,src] of [[gl.VERTEX_SHADER,vs],[gl.FRAGMENT_SHADER,fs]]) {
        const s=compile(type,src);
        gl.attachShader(p,s); gl.deleteShader(s);
      }
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p,gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(p));
      const u={};
      for (let i=0;i<gl.getProgramParameter(p,gl.ACTIVE_UNIFORMS);i++) {
        const name=gl.getActiveUniform(p,i).name;
        u[name]=gl.getUniformLocation(p,name);
      }
      return {p,u};
    }
    const bg=program(quad,cachedSky), bake=program(quad,bakeSky);
    const ball=program(quad,surface), line=program(paths,lineColor);
    // У WebGL2 контекст отдельный. Храним только видимый сектор с полями,
    // в экранных цветах RGBA8, без второй полноразмерной HDR-кубокарты.
    const skyFbo=gl.createFramebuffer();
    let skyTex=null;
    let skyW=0,skyH=0;
    function drawSky(sky) {
      skyTex ||= gl.createTexture();
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D,skyTex);
      if(sky.refresh) {
        gl.bindFramebuffer(gl.FRAMEBUFFER,skyFbo);
        if(skyW!==sky.width || skyH!==sky.height) {
          skyW=sky.width; skyH=sky.height;
          gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
          gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
          gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
          gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
          gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA8,skyW,skyH,0,gl.RGBA,gl.UNSIGNED_BYTE,null);
          gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,skyTex,0);
        }
        gl.viewport(0,0,skyW,skyH);
        gl.useProgram(bake.p);
        gl.uniform4f(bake.u.box,0,0,1,1);
        gl.uniformMatrix3fv(bake.u.view,false,sky.view);
        gl.uniform2fv(bake.u.lens,sky.lens);
        gl.uniform1i(bake.u.octaves,sky.octaves);
        gl.uniform1f(bake.u.extra,sky.detail);
        gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
        gl.bindFramebuffer(gl.FRAMEBUFFER,null);
      }
      gl.viewport(0,0,canvas.width,canvas.height);
      gl.useProgram(bg.p);
      gl.uniform4f(bg.u.box,0,0,1,1);
      gl.uniformMatrix3fv(bg.u.view,false,sky.warp);
      gl.uniform1i(bg.u.backdrop,0);
      gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
    }
    const terrain=program(terrainVS,terrainFS),geometry=new Map();
    const stones=program(stoneVS,stoneFS);
    function drawMesh(b) {
      let obj=geometry.get(b.id);
      if(!obj) {
        obj={vao:gl.createVertexArray(),vertex:gl.createBuffer(),index:gl.createBuffer()};
        geometry.set(b.id,obj);
      }
      gl.bindVertexArray(obj.vao);
      if(obj.mesh!==b.mesh) {
        gl.bindBuffer(gl.ARRAY_BUFFER,obj.vertex);
        gl.bufferData(gl.ARRAY_BUFFER,b.mesh.vertices,gl.STATIC_DRAW);
        for(let i=0;i<2;i++) {
          gl.vertexAttribPointer(i,3,gl.FLOAT,false,24,i*12);
          gl.enableVertexAttribArray(i);
        }
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,obj.index);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,b.mesh.indices,gl.STATIC_DRAW);
        obj.mesh=b.mesh;
      }
      if(b.instances) {
        if(!obj.instances) {
          obj.instances=gl.createBuffer();
          gl.bindBuffer(gl.ARRAY_BUFFER,obj.instances);
          gl.bufferData(gl.ARRAY_BUFFER,b.instances.byteLength,gl.DYNAMIC_DRAW);
          for(let i=0;i<3;i++) {
            gl.vertexAttribPointer(i+2,4,gl.FLOAT,false,48,16*i);
            gl.enableVertexAttribArray(i+2);
            gl.vertexAttribDivisor(i+2,1);
          }
        }
        gl.bindBuffer(gl.ARRAY_BUFFER,obj.instances);
        gl.bufferSubData(gl.ARRAY_BUFFER,0,b.instances,0,b.count*12);
        gl.drawElementsInstanced(gl.TRIANGLES,b.mesh.indices.length,gl.UNSIGNED_SHORT,0,b.count);
      } else gl.drawElements(gl.TRIANGLES,b.mesh.indices.length,gl.UNSIGNED_SHORT,0);
      gl.bindVertexArray(null);
    }
    // Один буфер на орбиту или группу точек, включая смену уровня детализации.
    const pathsById=new Map();
    function bindPath(item) {
      let entry=pathsById.get(item.id);
      if(!entry) {
        entry={buffer:gl.createBuffer(),capacity:0};
        pathsById.set(item.id,entry);
      }
      gl.bindBuffer(gl.ARRAY_BUFFER,entry.buffer);
      if(entry.item!==item || entry.version!==item.version) {
        if(item.xyz.byteLength>entry.capacity) {
          gl.bufferData(gl.ARRAY_BUFFER,item.xyz,gl.DYNAMIC_DRAW);
          entry.capacity=item.xyz.byteLength;
        } else gl.bufferSubData(gl.ARRAY_BUFFER,0,item.xyz);
        entry.item=item;
        entry.version=item.version;
      }
      gl.vertexAttribPointer(0,3,gl.FLOAT,false,0,0);
    }
    gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA);
    function upload(source) {
      const tex=gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D,tex);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);
      if(source) gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,source);
      else gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,1,1,0,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array(4));
      gl.generateMipmap(gl.TEXTURE_2D);
      return {tex,width:source?.width||1};
    }
    const empty=upload(null), field=upload(null);
    const maps=window.BHSolarTextures.create(upload,x=>gl.deleteTexture(x.tex),repaint,gl.getParameter(gl.MAX_TEXTURE_SIZE));
    for(const obj of [ball,terrain]) {
      gl.useProgram(obj.p);
      ['baseTex','auxTex','cloudTex','waterTex','plasmaTex'].forEach((key,i)=>gl.uniform1i(obj.u[key],i));
    }
    let lastStep=-1;
    function draw(frame) {
      maps.prepare(frame);
      const plasma=frame.plasma;
      gl.activeTexture(gl.TEXTURE4);
      gl.bindTexture(gl.TEXTURE_2D,field.tex);
      if(plasma && lastStep!==plasma.version) {
        gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,plasma.width,plasma.height,0,gl.RGBA,gl.UNSIGNED_BYTE,plasma.pixels);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
        lastStep=plasma.version;
      }
      const {matrix,lens,bodies,lines,dpr,width,height}=frame;
      function use(prog){
        gl.useProgram(prog.p);
        gl.uniformMatrix3fv(prog.u.view,false,matrix);
        gl.uniform2fv(prog.u.lens,lens);
        return prog.u;
      }
      gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      drawSky(frame.sky);
      gl.enable(gl.BLEND);
      gl.enableVertexAttribArray(0);
      const path=use(line);
      for (const item of lines) {
        bindPath(item);
        gl.uniform4fv(path.tint,item.tint);
        gl.uniform1f(path.pointSize,(item.size||1)*dpr);
        gl.drawArrays(item.size ? gl.POINTS : gl.LINE_LOOP,0,item.xyz.length/3);
      }
      gl.disableVertexAttribArray(0);
      // Орбиты — подсказки. Их линии не должны прорезать диск ближайшего тела.
      gl.enable(gl.DEPTH_TEST);
      if(frame.rocks?.some(g=>g.count)) {
        gl.uniform3fv(use(stones).origin,frame.origin.map(v=>v/frame.distance));
        for(const group of frame.rocks) if(group.count) drawMesh(group);
      }
      let u,activeProgram;
      for (const b of bodies) {
        if (!b.visible || b.px < .26) continue;
        const program=b.mesh?terrain:ball;
        if(activeProgram!==program) {
          u=use(program);
          activeProgram=program;
        }
        gl.uniform4fv(u['shadowData[0]'],b.shadow);
        const textures=maps.forBody(b);
        for(let i=0;i<4;i++) {
          gl.activeTexture(gl.TEXTURE0+i);
          gl.bindTexture(gl.TEXTURE_2D,(textures[i]||empty).tex);
        }
        const px=b.px*dpr;
        gl.uniform4fv(u.layers,textures.map(t=>t?1:0));
        gl.uniform4fv(u.air,b.air||[0,0,0,0]);
        gl.uniform4f(u.detail,frame.physics?frame.steps:0,frame.activity,frame.clouds,px);
        gl.uniform1f(u.lodMain,Math.max(0,Math.log2((textures[0]?.width||1)/(6.28*px))));
        gl.uniform1f(u.lodExtra,Math.max(0,Math.log2(2048/(6.28*px))));
        if(!b.mesh) gl.uniform4fv(u.box,b.box);
        gl.uniform3fv(u.center,b.v);
        gl.uniform3fv(u.light,b.light);
        gl.uniform1f(u.radius,b.rad);
        gl.uniform1f(u.spin,b.spin);
        gl.uniform1f(u.tilt,b.tilt);
        gl.uniform1i(u.kind,b.type);
        if(b.mesh) drawMesh(b);
        else gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
      }
    }
    function suspend(focus) {
      maps.suspend(focus);
      if(skyTex) {
        gl.bindFramebuffer(gl.FRAMEBUFFER,skyFbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,null,0);
        gl.bindFramebuffer(gl.FRAMEBUFFER,null);
        gl.deleteTexture(skyTex);
        skyTex=null;
        skyW=skyH=0;
      }
    }
    return {draw,mode:'WebGL2',report:maps.report,suspend};
  }
  window.BHSolarGL={create};
})();
