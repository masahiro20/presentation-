/**
 * 外壁と庭の敷物の素材（模様はシェーダーで描く。写真素材は読まない）。
 * 目地の凹凸は、画素より細かくなる距離では色だけにする（法線を傾けると、ちぎれた白い線に見えるため）
 */
import * as THREE from 'three';

const NOISE = `
float sHash(vec2 p){ vec3 q=fract(vec3(p.xyx)*0.1031); q+=dot(q,q.yzx+33.33); return fract((q.x+q.y)*q.z); }
float sNoise(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
  return mix(mix(sHash(i),sHash(i+vec2(1,0)),f.x),mix(sHash(i+vec2(0,1)),sHash(i+vec2(1,1)),f.x),f.y); }
float sFbm(vec2 p){ return sNoise(p)*0.55+sNoise(p*2.13+7.1)*0.28+sNoise(p*4.31+3.7)*0.17; }
/* 目地の濃さ 0..1（1 = 目地）。幅 w が画素 aa より細いときは、画素の中の割合だけ薄く出す */
float sLine(float x, float period, float w, float aa){ float d=abs(fract(x/period+0.5)-0.5)*period; float a=max(aa,1e-4)*0.75; return (1.0-smoothstep(w*0.5, w*0.5+a, d))*min(1.0,(w+a*0.5)/(a*1.6)); }
vec3 sBump(vec3 pos, vec3 N, float h){ vec3 sx=dFdx(pos), sy=dFdy(pos); vec3 R1=cross(sy,N), R2=cross(N,sx);
  float det=dot(sx,R1); vec3 g=sign(det)*(dFdx(h)*R1+dFdy(h)*R2); return normalize(abs(det)*N-g); }
`;

function patterned(p: THREE.MeshStandardMaterialParameters, key: string, attr: string, color: string): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial(p);
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', `#include <common>\nattribute vec3 ${attr}; attribute vec2 aUv; varying vec3 vK; varying vec2 vTu;`).replace('#include <begin_vertex>', `#include <begin_vertex>\nvK=${attr}; vTu=aUv;`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>\n${NOISE}\nvarying vec3 vK; varying vec2 vTu; float sH=0.0; float sRough=-1.0;`)
      .replace('#include <color_fragment>', `#include <color_fragment>\n{${color}}`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nif(sRough>=0.0) roughnessFactor=sRough;')
      .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\nnormal=sBump(-vViewPosition,normal,sH);');
  };
  m.customProgramCacheKey = () => key;
  return m;
}

/** 外壁: 塗り壁・横張り・石積み調・縦の金属板・大きな目地。aWall = (仕上げの番号, 種 0..1, 壁の上端の高さ m)、uv = (壁に沿った m, 足元からの m) */
export function wallSkin(): THREE.MeshStandardMaterial {
  return patterned(
    { color: '#ffffff', vertexColors: true, roughness: 0.9 },
    'town-wallskin-1',
    'aWall',
    `
    float u=vTu.x, v=vTu.y; vec2 fw=fwidth(vTu)+1e-4; float aa=max(fw.x,fw.y); float st=vK.x, s=vK.y*61.0; vec3 c=diffuseColor.rgb;
    float close=1.0-smoothstep(0.0012,0.0045,aa); float near=1.0-smoothstep(0.008,0.04,aa); float mid=1.0-smoothstep(0.05,0.22,aa);
    float big=sFbm(vec2(u*0.35+s,v*0.5+s*1.7)); c*=0.965+big*0.07;
    if(st<0.5){ float g=sNoise(vTu*150.0)*0.6+sNoise(vTu*330.0)*0.4; c*=mix(1.0,0.965+g*0.06,near); sH=g*0.0009*close; }
    else if(st<1.5){
      /* 横張り: 板の働き幅 45.5 cm の中に 3 段の浅い段。継ぎ目は 3.03 m おき */
      float row=0.1517; float l=sLine(v,row,0.0045,fw.y); float b=sLine(v,0.455,0.006,fw.y); float j=sLine(u+s,3.03,0.007,fw.x);
      float t=fract(v/row); c*=1.0-0.16*l-0.10*b; c*=1.0-0.12*j*mid; c*=mix(1.0,0.985+0.03*t,mid);
      c*=0.99+0.02*sHash(vec2(floor(v/0.455),floor((u+s)/3.03))); float n=sNoise(vec2(u*26.0,v*150.0)); c*=mix(1.0,0.975+0.05*n,near); sH=((1.0-l)*0.0022+n*0.0004)*close; }
    else if(st<2.5){
      float rowN=floor(v/0.152); float uu=u+s+sHash(vec2(rowN,s))*0.45; float cell=floor(uu/0.455); float l=max(sLine(v,0.152,0.007,fw.y),sLine(uu,0.455,0.007,fw.x));
      float r=sHash(vec2(rowN,cell)+s); c*=mix(1.0,0.93+0.13*r,mid)*(1.0-0.2*l); float n=sNoise(vTu*34.0); c*=mix(1.0,0.96+0.08*n,near); sH=((1.0-l)*0.004+n*0.002)*close; }
    else if(st<3.5){
      float x=fract((u+s)/0.19); float rib=smoothstep(0.0,0.12,x)*(1.0-smoothstep(0.55,0.67,x)); c*=mix(1.0,0.9+0.14*rib,mid); sH=rib*0.006*near; sRough=0.55; }
    else { float l=max(sLine(v+0.02,2.9,0.018,fw.y),sLine(u+s,0.606,0.008,fw.x)); c*=1.0-0.16*l*mix(0.6,1.0,mid); float n=sNoise(vTu*40.0); c*=mix(1.0,0.975+0.05*n,near); sH=((1.0-l)*0.004+n*0.0006)*close; }
    /* 雨だれ・足元の跳ね返り */
    float streak=sNoise(vec2(u*5.0+s,v*0.22)); c*=1.0-0.045*smoothstep(0.55,0.95,streak)*smoothstep(0.0,1.2,v); c*=mix(0.92,1.0,smoothstep(0.35,1.5,v+0.25*big));
    /* 基礎・擁壁（床の高さから 38 cm まで。坂では下へ続く） */
    float f=1.0-smoothstep(0.36,0.36+max(fw.y,0.004),v); vec3 con=vec3(0.40,0.395,0.375)*(0.88+0.22*sFbm(vTu*vec2(1.6,2.4)+s)); con*=1.0-0.12*sLine(v,0.9,0.012,fw.y)*step(v,-0.3); c=mix(c,con,f);
    c*=1.0-0.25*(1.0-smoothstep(0.012,0.02+fw.y,abs(v-0.37)))*near;
    /* 軒の下のかげり */
    c*=mix(0.70,1.0,smoothstep(0.0,0.75,vK.z-v));
    diffuseColor.rgb=c;`,
  );
}

/** 庭の敷物: aKind = (種類, 種, 0)、uv = 位置 (m) */
export function yardSkin(): THREE.MeshStandardMaterial {
  return patterned(
    { color: '#ffffff', vertexColors: true, roughness: 0.95, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -60 },
    'town-yard-2',
    'aKind',
    `
    vec2 p=vTu; vec2 fw=fwidth(p)+1e-4; float aa=max(fw.x,fw.y); float near=1.0-smoothstep(0.006,0.05,aa); float mid=1.0-smoothstep(0.05,0.3,aa); float close=1.0-smoothstep(0.002,0.008,aa);
    float st=vK.x, s=vK.y*41.0; vec3 c=diffuseColor.rgb; float med=sFbm(p*0.9+s);
    if(st<0.5){ float l=max(sLine(p.x+s,1.8,0.012,fw.x),sLine(p.y+s,1.8,0.012,fw.y)); float n=sNoise(p*70.0)*0.5+sNoise(p*160.0)*0.5; c*=(0.9+0.18*med)*(1.0-0.2*l)*mix(1.0,0.9+0.2*n,near); }
    else if(st<1.5){ float row=floor(p.y/0.3); float x=p.x+mod(row,2.0)*0.15; float l=max(sLine(p.y,0.3,0.009,fw.y),sLine(x,0.3,0.009,fw.x)); float r=sHash(vec2(row,floor(x/0.3))+s); c*=mix(1.0,0.86+0.26*r,mid)*(1.0-0.28*l)*(0.95+0.1*med); sH=(1.0-l)*0.002*close; }
    else if(st<2.5){ float n=sNoise(p*52.0), m=sNoise(p*118.0+3.0); c*=(0.88+0.2*med)*mix(1.0,0.62+0.5*n+0.26*m,near); sH=(n*0.004+m*0.002)*close; }
    else if(st<3.5||st>5.5){ float b=sNoise(vec2(p.x*57.0+p.y*21.0,p.y*63.0-p.x*17.0))*0.6+sNoise(p*22.0)*0.4; float bald=smoothstep(0.62,0.8,sFbm(p*0.7+s)); c=mix(c,vec3(0.30,0.25,0.16),bald*0.4); c*=(0.8+0.36*med)*mix(1.0,0.55+0.9*b,mid); sH=b*0.02*close; }
    else if(st<4.5){ float n=sNoise(p*24.0), m=sNoise(p*70.0); c*=(0.82+0.3*med)*mix(1.0,0.66+0.4*n+0.26*m,near); sH=(n*0.012+m*0.004)*close; }
    else { float n=sNoise(vec2(p.x*9.0,p.y*9.0)), m=sNoise(p*38.0); c*=(0.8+0.3*med)*mix(1.0,0.72+0.32*n+0.24*m,mid); }
    diffuseColor.rgb=c;`,
  );
}
