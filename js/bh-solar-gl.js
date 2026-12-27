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
  const sky = header + `
    float stars(vec3 n,float freq) {
      vec3 q=n*freq;
      vec3 p=fract(q)-.5;
      float b=hash(floor(q));
      float size=clamp(freq*length(fwidth(n))*.32,.075,.29);
      return smoothstep(.948,1.,b)*exp(-dot(p,p)/(size*size));
    }
    void main(){
      vec3 n=transpose(view)*normalize(vec3(uv/lens,1.));
      float band=dot(n,normalize(vec3(.33,.9,.42)));
      float v=noise3(n*8.)*.68+noise3(n*21.)*.32;
      float dust=exp(-abs(band+(v-.5)*.24)*5.)*v*v;
      vec3 c=vec3(.014,.022,.049)+dust*vec3(.19,.21,.33);
      c+=stars(n,208.)*vec3(.69,.78,.98)+stars(n,95.)*vec3(1.,.927,.76);
      color=vec4(c,1.);
    }`;
  const surface=header+`
    uniform vec3 center, light;
    uniform float radius, spin, tilt;
    uniform int kind;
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
    float rings(float r){
      float a=smoothstep(1.19,1.35,r)*(1.-smoothstep(2.27,2.32,r));
      a*=1.-.94*smoothstep(1.91,1.946,r)*(1.-smoothstep(2.013,2.036,r));
      return a*(.68+.12*sin(102.*r)+.06*sin(226.*r)+.1*sin(19.*r));
    }
    void main(){
      vec3 ray=normalize(vec3(uv/lens,1.));
      float t=dot(center,ray);
      vec3 off=(t*ray-center)/radius;
      float d=length(off);
      vec3 axis=vec3(0.,cos(tilt),-sin(tilt));
      vec3 c=vec3(0.);
      float a=0.,hit=t;
      float aa=max(.00001,fwidth(d)*.55);
      if(d<1.+aa && t>0.){
        float dz=sqrt(max(0.,1.-d*d));
        hit=t-radius*dz;
        vec3 n=transpose(view)*normalize(off-ray*dz);
        vec3 p=n; p.yz=turn(tilt)*p.yz; p.xz=turn(-spin)*p.xz;
        c=paint(p);
        if(kind==0) c*=.81+.23*sqrt(dz);
        else {
          float sun=dot(n,light);
          float lit=pow(max(0.,sun),.66);
          if(kind==6 && abs(dot(light,axis))>.001){
            float q=-dot(n,axis)/dot(light,axis);
            if(q>0.) lit*=1.-rings(length(n+light*q));
          }
          c*=.115+lit*1.12;
          if(kind==3 || kind==7 || kind==8)
            c+=vec3(.14,.52,1.)*pow(1.-dz,2.6)*smoothstep(-.24,.4,sun);
          if(kind==2 || kind==11) c+=vec3(1.,.59,.18)*pow(1.-dz,2.)*smoothstep(-.2,.35,sun);
        }
        a=1.-smoothstep(1.-aa,1.+aa,d);
      }
      if(kind==0){
        float edge=max(0.,d-1.);
        float flare=.49*exp(-edge*9.)+.27*exp(-edge*1.8)+.09*exp(-edge*.49);
        c=mix(vec3(1.,.48,.126),c,a);
        a=max(a,flare);
      }
      if(kind==6){
        vec3 axisV=view*axis;
        float denom=dot(ray,axisV);
        if(abs(denom)>.00001){
          float k=dot(center,axisV)/denom;
          vec3 q=transpose(view)*(ray*k-center)/radius;
          float r=length(q);
          if(k>0. && (a==0. || k<hit) && r>1.19 && r<2.32){
            float opacity=rings(r);
            float shade=dot(q,light)<0.?smoothstep(.97,1.04,length(cross(q,light))):1.;
            vec3 tint=mix(vec3(.7,.55,.42),vec3(.99,.88,.71),.5+.5*sin(r*16.));
            c=mix(c,tint*(.22+.78*shade),a>0.?opacity:1.);
            a=max(a,opacity); hit=k;
          }
        }
      }
      if(a<.006 || hit<=0.) discard;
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

  function create(canvas) {
    const gl=canvas.getContext('webgl2',{alpha:false, antialias:true, preserveDrawingBuffer:false});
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
    const bg=program(quad,sky), ball=program(quad,surface), line=program(paths,lineColor);
    const vbo=gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER,vbo);
    gl.vertexAttribPointer(0,3,gl.FLOAT,false,0,0);
    gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA);
    function draw(frame) {
      const {matrix,lens,bodies,lines,dpr,width,height}=frame;
      function use(prog){
        gl.useProgram(prog.p);
        gl.uniformMatrix3fv(prog.u.view,false,matrix);
        gl.uniform2fv(prog.u.lens,lens);
        return prog.u;
      }
      gl.viewport(0,0,canvas.width,canvas.height);
      gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.uniform4f(use(bg).box,0,0,1,1);
      gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
      gl.enable(gl.BLEND);
      gl.enable(gl.DEPTH_TEST);
      gl.enableVertexAttribArray(0);
      const path=use(line);
      for (const item of lines) {
        gl.bufferData(gl.ARRAY_BUFFER,item.xyz,gl.STREAM_DRAW);
        gl.uniform4fv(path.tint,item.tint);
        gl.uniform1f(path.pointSize,(item.size||1)*dpr);
        gl.drawArrays(item.size ? gl.POINTS : gl.LINE_LOOP,0,item.xyz.length/3);
      }
      gl.disableVertexAttribArray(0);
      const u=use(ball);
      for (const b of bodies) {
        if (!b.visible || b.px < .26) continue;
        const pad=b.type===0 ? 8 : b.type===6 ? 2.4 : 1.04;
        // Квадрат покрывает силуэт и при наклонном взгляде вблизи.
        const bound=pad*b.px*(1+Math.hypot(b.v[0],b.v[1])/b.v[2]) /
          Math.max(.05,1-pad*b.rad/b.v[2])+2;
        gl.uniform4f(u.box,2*b.x/width-1,1-2*b.y/height,2*bound/width,2*bound/height);
        gl.uniform3fv(u.center,b.v);
        gl.uniform3fv(u.light,b.light);
        gl.uniform1f(u.radius,b.rad);
        gl.uniform1f(u.spin,b.spin);
        gl.uniform1f(u.tilt,b.tilt);
        gl.uniform1i(u.kind,b.type);
        gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
      }
    }
    return {draw,mode:'WebGL2'};
  }
  window.BHSolarGL={create};
})();
