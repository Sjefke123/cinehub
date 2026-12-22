// Real-time upscaling on the viewer's graphics chip: bicubic enlargement plus contrast-adaptive sharpening.
// It makes low-resolution video look cleaner on big screens; it cannot add detail that was never recorded.
const VERTEX = `#version 300 es
out vec2 uv; void main(){ vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2); uv=vec2(p.x,1.-p.y); gl_Position=vec4(p*2.-1.,0,1); }`;
const FRAGMENT = `#version 300 es
precision highp float; in vec2 uv; out vec4 c; uniform sampler2D t; uniform vec2 size;
vec4 w(float v){ vec4 n=vec4(1,2,3,4)-v, s=n*n*n; float x=s.x, y=s.y-4.*s.x, z=s.z-4.*s.y+6.*s.x; return vec4(x,y,z,6.-x-y-z)/6.; }
vec3 catmull(vec2 p){ vec2 s=p*size-.5, f=fract(s), b=(floor(s)+.5)/size, d=1./size; vec2 f2=f*f,f3=f2*f;
 vec2 a0=-.5*f3+f2-.5*f, a1=1.5*f3-2.5*f2+1., a2=-1.5*f3+2.*f2+.5*f, a3=.5*f3-.5*f2; vec3 r=vec3(0);
 vec2 k[4]; k[0]=a0;k[1]=a1;k[2]=a2;k[3]=a3;
 for(int j=0;j<4;j++) for(int i=0;i<4;i++) r+=texture(t,b+vec2(float(i-1),float(j-1))*d).rgb*k[i].x*k[j].y; return clamp(r,0.,1.); }
void main(){ vec2 d=.5/size; vec3 m=catmull(uv), n=texture(t,uv-vec2(0,d.y)).rgb, s=texture(t,uv+vec2(0,d.y)).rgb, e=texture(t,uv+vec2(d.x,0)).rgb, o=texture(t,uv-vec2(d.x,0)).rgb;
 vec3 lo=min(m,min(min(n,s),min(e,o))), hi=max(m,max(max(n,s),max(e,o))); vec3 amount=sqrt(clamp(min(lo,1.-hi)/max(hi,.001),0.,1.))*.55;
 vec3 r=m+(m-(n+s+e+o)*.25)*amount*2.; c=vec4(clamp(r,lo-.04,hi+.04),1); }`;

export function upscaler(video, onState) {
  const canvas = document.createElement('canvas');
  canvas.className = 'upscaled'; canvas.hidden = true;
  let gl, sizeAt, target = 0, stopped = false, failed = false;
  function init() {
    gl = canvas.getContext('webgl2', { alpha: false, antialias: false });
    if (!gl) return false;
    const program = gl.createProgram();
    for (const [type, code] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) { const s = gl.createShader(type); gl.shaderSource(s, code); gl.compileShader(s); gl.attachShader(program, s); }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return false;
    gl.useProgram(program); sizeAt = gl.getUniformLocation(program, 'size');
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    return true;
  }
  function draw() {
    const { videoWidth: w, videoHeight: h } = video;
    const active = !failed && target > 0 && h > 0 && h < target;
    if (active && (gl || init())) {
      const cw = Math.round(target * w / h);
      if (canvas.width !== cw || canvas.height !== target) { canvas.width = cw; canvas.height = target; gl.viewport(0, 0, cw, target); }
      try {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, video);
        gl.uniform2f(sizeAt, w, h); gl.drawArrays(gl.TRIANGLES, 0, 3);
      } catch { failed = true; } // the browser does not allow reading this video
    } else if (active) failed = true;
    const on = active && !failed;
    if (canvas.hidden === on) canvas.hidden = !on;
    onState(on ? `${h}p → ${target}p` : h ? `${h}p` : '');
  }
  const next = () => { if (!stopped) video.requestVideoFrameCallback ? video.requestVideoFrameCallback(loop) : requestAnimationFrame(loop); };
  const loop = () => { if (stopped) return; draw(); next(); };
  next();
  return { canvas, set: v => { target = v; if (video.readyState >= 2) draw(); }, stop: () => { stopped = true; gl?.getExtension('WEBGL_lose_context')?.loseContext(); } };
}
