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
      tint:vec4f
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
    fn stars(n:vec3f,freq:f32)->f32 {
      let q=n*freq;
      let p=fract(q)-vec3f(0.5);
      let b=hash(floor(q));
      let size=clamp(freq*length(fwidth(n))*0.32,0.075,0.29);
      return smoothstep(0.948,1.0,b)*exp(-dot(p,p)/(size*size));
    }
    @fragment fn sky(v:Vertex)->@location(0) vec4f {
      let n=transpose(u.view)*normalize(vec3f(v.uv/u.lens.xy,1.0));
      let band=dot(n,normalize(vec3f(0.33,0.9,0.42)));
      let val=noise3(n*8.0)*0.68+noise3(n*21.0)*0.32;
      let dust=exp(-abs(band+(val-0.5)*0.24)*5.0)*val*val;
      var c=vec3f(0.014,0.022,0.049)+dust*vec3f(0.19,0.21,0.33);
      c+=stars(n,208.0)*vec3f(0.69,0.78,0.98)+stars(n,95.0)*vec3f(1.0,0.927,0.76);
      return vec4f(c,1.0);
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
        buffer:{type:'uniform',hasDynamicOffset:true,minBindingSize:192}
      }]});
      const images=device.createBindGroupLayout({entries:[
        {binding:0,visibility:GPUShaderStage.FRAGMENT,sampler:{}},
        ...[1,2,3,4,5].map(binding=>({binding,visibility:GPUShaderStage.FRAGMENT,texture:{}}))
      ]});
      const blend={
        color:{srcFactor:'src-alpha',dstFactor:'one-minus-src-alpha'},
        alpha:{srcFactor:'one',dstFactor:'one-minus-src-alpha'}
      };
      function program(vs,fs,topology,stepMode) {
        const buffers=stepMode?[{arrayStride:12,stepMode,attributes:[
          {shaderLocation:0,format:'float32x3',offset:0}
        ]}]:[];
        if(vs==='path') buffers.push({arrayStride:12,stepMode,attributes:[
          {shaderLocation:1,format:'float32x3',offset:0}
        ]});
        return device.createRenderPipeline({
          label:'solar '+vs+'/'+fs,
          layout:device.createPipelineLayout({bindGroupLayouts:fs==='sphere'?[globals,images]:[globals]}),
          vertex:{module,entryPoint:vs,buffers},
          fragment:{module,entryPoint:fs,targets:[{format,blend}]},
          primitive:{topology},
          depthStencil:{format:depthFormat,depthWriteEnabled:fs==='sphere',depthCompare:'less-equal'}
        });
      }
      const sky=program('quad','sky','triangle-strip');
      const body=program('quad','sphere','triangle-strip');
      const orbit=program('path','lineColor','triangle-strip','instance');
      const rocks=program('rock','ink','triangle-strip','instance');
      const values=new Float32Array(64*stride/4);
      const uniforms=device.createBuffer({size:values.byteLength,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
      const shared=device.createBindGroup({layout:globals,entries:[
        {binding:0,resource:{buffer:uniforms,size:192}}
      ]});
      const points=new Float32Array(3*12288);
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
        const pass=encoder.beginRenderPass({
          colorAttachments:[target(ctx.getCurrentTexture().createView())],
          depthStencilAttachment:{view:depth.createView(),depthLoadOp:'clear',depthClearValue:1,depthStoreOp:'discard'}
        });
        let index=0,used=0;
        function slot() {
          const offset=index++*stride;
          const i=offset/4;
          for(let k=0;k<3;k++) {
            for(let j=0;j<3;j++) values[i+4*k+j]=matrix[3*k+j];
          }
          values.set(lens,i+12);
          pass.setBindGroup(0,shared,[offset]);
          return i;
        }
        pass.setPipeline(sky);
        values.set([0,0,1,1],slot()+16);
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
        pass.setPipeline(body);
        for(const b of bodies) {
          if(!b.visible || b.px<0.26) continue;
          const list=maps.forBody(b), px=b.px*dpr;
          const i=slot();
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
          pass.draw(4);
        }
        pass.end();
        device.queue.writeBuffer(uniforms,0,values.buffer,0,index*stride);
        if(used) device.queue.writeBuffer(vertices,0,points.buffer,0,used*4);
        device.queue.submit([encoder.finish()]);
      }
      function dispose() {
        disposed=true;
        maps.dispose();
        empty.tex.destroy(); field?.tex.destroy();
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
