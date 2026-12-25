/**
 * 想定の街並みの素材（写真素材を読まず、模様はシェーダーで描く。通信も読み込み待ちも無い）。
 * 近くでは目地・瓦の並び・舗装のざらつき、遠くではその平均の色にならす（細かい模様のちらつきを出さない）。
 */
import * as THREE from 'three';

/** 共通: 値ノイズと、模様の高さから法線を傾ける関数 */
const NOISE = `
float tHash(vec2 p){ vec3 q=fract(vec3(p.xyx)*0.1031); q+=dot(q,q.yzx+33.33); return fract((q.x+q.y)*q.z); }
float tNoise(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
  return mix(mix(tHash(i),tHash(i+vec2(1,0)),f.x),mix(tHash(i+vec2(0,1)),tHash(i+vec2(1,1)),f.x),f.y); }
float tFbm(vec2 p){ return tNoise(p)*0.55+tNoise(p*2.13+7.1)*0.28+tNoise(p*4.31+3.7)*0.17; }
/* 目地: 0 = 目地の底、1 = 面。w = 目地の半分の幅、aa = 1 画素の大きさ */
float tGroove(float x, float period, float w, float aa){ float d=abs(fract(x/period+0.5)-0.5)*period; return smoothstep(w-aa, w+aa, d); }
vec3 tBump(vec3 pos, vec3 N, float h, float face){ vec3 sx=dFdx(pos), sy=dFdy(pos); vec3 R1=cross(sy,N), R2=cross(N,sx);
  float det=dot(sx,R1)*face; vec3 g=sign(det)*(dFdx(h)*R1+dFdy(h)*R2); return normalize(abs(det)*N-g); }
`;

/** 写真と建物の外の、遠くの家並みの印象（屋根の色のます目・道・緑）。近くで見る所ではない */
const FAR = `
vec3 farTown(vec2 p, vec3 base){ vec3 c=mix(vec3(dot(base,vec3(0.3,0.59,0.11))),vec3(0.36,0.385,0.40),0.7)*(0.94+0.12*tNoise(p*0.012)); vec2 q=mat2(0.94,0.34,-0.34,0.94)*p; float fwq=max(fwidth(q.x),fwidth(q.y));
        /* 家並みに見える大きさの、屋根の色のます目と、間の道・緑（遠目の印象だけ） */
        vec2 cell=floor(q/vec2(13.0,11.0)); vec2 f=fract(q/vec2(13.0,11.0)); float r=tHash(cell), r2=tHash(cell+17.0);
        float in1=smoothstep(0.1,0.16,f.x)*smoothstep(0.9,0.84,f.x)*smoothstep(0.12,0.18,f.y)*smoothstep(0.88,0.82,f.y)*step(0.18,r2)*step(0.12,fract(cell.y/4.0+0.01));
        vec3 roof=mix(vec3(0.27,0.285,0.31),vec3(0.52,0.53,0.54),r*r); roof=mix(roof,vec3(0.40,0.33,0.30),step(0.94,r2)); roof*=f.y<0.5?1.15:0.8;
        float ft=1.0-smoothstep(3.0,14.0,fwq); c=mix(c,roof,in1*ft*0.32); c=mix(c,mix(c,vec3(0.36,0.38,0.395),0.6),1.0-ft);
        c=mix(c,vec3(0.19,0.25,0.16),0.6*smoothstep(0.56,0.7,tNoise(p*0.011+31.0)+0.15*(tNoise(p*0.2)-0.5)));  return c; }
`;

interface Hooks {
  /** 頂点: 追加の宣言・代入 */
  vPars?: string;
  vMain?: string;
  fPars?: string;
  /** 色（diffuseColor.rgb を書き換える。tH に模様の高さ (m)、tRough に粗さを入れる） */
  color: string;
  uniforms?: Record<string, { value: unknown }>;
  key: string;
}

/** 標準の素材に、色・凹凸・粗さの模様を差し込む */
function patterned(p: THREE.MeshStandardMaterialParameters, h: Hooks): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial(p);
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, h.uniforms ?? {});
    sh.vertexShader = sh.vertexShader.replace('#include <common>', `#include <common>\n${h.vPars ?? ''}`).replace('#include <begin_vertex>', `#include <begin_vertex>\n${h.vMain ?? ''}`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>\n${NOISE}\n${h.fPars ?? ''}\nfloat tH=0.0; float tRough=-1.0;`)
      .replace('#include <color_fragment>', `#include <color_fragment>\n{${h.color}}`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nif(tRough>=0.0) roughnessFactor=tRough;')
      .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\nnormal=tBump(-vViewPosition,normal,tH,1.0);');
  };
  m.customProgramCacheKey = () => h.key;
  return m;
}

/** 外壁: 塗り壁・横張り・石積み調・縦の金属板・大きな目地。aWall = (仕上げの番号, 種 0..1, 壁の上端の高さ m)、uv = (壁に沿った m, 足元からの m) */
export function wallMaterial(): THREE.MeshStandardMaterial {
  return patterned(
    { color: '#ffffff', vertexColors: true, roughness: 0.9 },
    {
      key: 'town-wall-3',
      vPars: 'attribute vec3 aWall; attribute vec2 aUv; varying vec3 vWall; varying vec2 vTu;',
      vMain: 'vWall=aWall; vTu=aUv;',
      fPars: 'varying vec3 vWall; varying vec2 vTu;',
      color: `
        float u=vTu.x, v=vTu.y; vec2 fw=fwidth(vTu)+1e-4; float aa=max(fw.x,fw.y);
        float near=1.0-smoothstep(0.012,0.06,aa); float mid=1.0-smoothstep(0.05,0.22,aa);
        float st=vWall.x; vec3 c=diffuseColor.rgb; float s=vWall.y*61.0;
        float big=tFbm(vec2(u*0.35+s, v*0.5+s*1.7));
        c*=0.955+big*0.09;
        if(st<0.5){ float g=tNoise(vTu*46.0)+0.5*tNoise(vTu*97.0); c*=mix(1.0,0.965+g*0.047,near); tH=g*0.0012*near; }
        else if(st<1.5){ float g=tGroove(v,0.152,0.006,fw.y); float j=tGroove(u+s,3.03,0.004,fw.x); float t=fract(v/0.152);
          c*=mix(0.955,1.0,mix(1.0,g,mid))*mix(1.0,mix(0.88,1.0,j),near); c*=mix(1.0,0.98+0.03*t,mid); c*=0.985+0.03*tHash(vec2(floor(v/0.152),floor((u+s)/3.03))); tH=(g*0.002+t*0.002)*near; }
        else if(st<2.5){ float row=floor(v/0.152); float uu=u+s+tHash(vec2(row,s))*0.45; float cell=floor(uu/0.455);
          float g=tGroove(v,0.152,0.005,fw.y)*tGroove(uu,0.455,0.005,fw.x); float r=tHash(vec2(row,cell)+s);
          c*=mix(1.0,0.93+0.13*r,mid)*mix(0.95,1.0,mix(1.0,g,mid)); float n=tNoise(vTu*30.0); c*=mix(1.0,0.96+0.08*n,near); tH=(g*0.006+r*0.004+n*0.003)*near; }
        else if(st<3.5){ float x=fract((u+s)/0.19); float rib=smoothstep(0.0,0.12,x)*(1.0-smoothstep(0.55,0.67,x)); c*=mix(1.0,0.9+0.14*rib,mid); tH=rib*0.006*near; tRough=0.6; }
        else { float g=tGroove(v+0.02,2.9,0.008,fw.y)*tGroove(u+s,0.606,0.004,fw.x); c*=mix(0.9,1.0,mix(1.0,g,mid)); float n=tNoise(vTu*30.0); c*=mix(1.0,0.975+0.05*n,near); tH=(g*0.006+n*0.001)*near; }
        /* 雨だれ: 縦に長い薄い筋。足元の跳ね返り */
        float streak=tNoise(vec2(u*5.0+s,v*0.22)); c*=1.0-0.05*smoothstep(0.55,0.95,streak);
        c*=mix(0.90,1.0,smoothstep(0.35,1.5,v+0.25*big));
        /* 基礎 */
        float f=1.0-smoothstep(0.36,0.36+max(fw.y,0.004),v); vec3 con=vec3(0.36,0.35,0.33)*(0.9+0.2*tFbm(vTu*3.0+s)); c=mix(c,con,f);
        c*=mix(1.0,0.72,f*0.0+smoothstep(0.02,0.0,abs(v-0.37)-fw.y*0.5)*near);
        /* 軒の下のかげり（空からの光が届かない） */
        c*=mix(0.66,1.0,smoothstep(0.0,0.75,vWall.z-v));
        diffuseColor.rgb=c;`,
    },
  );
}

/** 屋根: 瓦・スレート・金属の縦葺き・陸屋根。aRoof = (葺き方の番号, 種)、uv = (軒に沿った m, 流れに沿った m) */
export function roofMaterial(): THREE.MeshStandardMaterial {
  return patterned(
    { color: '#ffffff', vertexColors: true, roughness: 0.8 },
    {
      key: 'town-roof-3',
      vPars: 'attribute vec2 aRoof; attribute vec2 aUv; varying vec2 vRoof; varying vec2 vTu;',
      vMain: 'vRoof=aRoof; vTu=aUv;',
      fPars: 'varying vec2 vRoof; varying vec2 vTu;',
      color: `
        float u=vTu.x, v=vTu.y; vec2 fw=fwidth(vTu)+1e-4; float aa=max(fw.x,fw.y); float st=vRoof.x, s=vRoof.y*53.0;
        float mid=1.0-smoothstep(0.05,0.17,aa); float near=1.0-smoothstep(0.02,0.08,aa);
        vec3 c=diffuseColor.rgb; float big=tFbm(vec2(u*0.5+s,v*0.35)); c*=0.9+0.2*big; /* 計画の家を引き立てるため、まわりの屋根は色を少し抑えて明るめに */ c=mix(c,vec3(dot(c,vec3(0.3,0.59,0.11))),0.35); c=c*0.88+vec3(0.036,0.040,0.045);
        if(st<0.5){ float row=floor(v/0.235); float x=u/0.265; float cell=floor(x); float wv=0.5+0.5*cos((x-cell)*6.2832); float t=fract(v/0.235);
          float r=tHash(vec2(cell,row)+s); c*=mix(1.0,0.9+0.18*r,mid); c*=mix(1.0,(0.74+0.36*wv)*(0.8+0.28*smoothstep(0.0,0.22,t)),mid); tH=(wv*0.035+(1.0-t)*0.022)*mid; tRough=0.52; }
        else if(st<1.5){ float row=floor(v/0.182); float uu=u+tHash(vec2(row,s))*0.9; float cell=floor(uu/0.303); float t=fract(v/0.182);
          float r=tHash(vec2(cell,row)+s); c*=mix(1.0,0.9+0.2*r,mid); c*=mix(1.0,mix(0.7,1.0,smoothstep(0.0,0.1+fw.y/0.182,t)),mid); c*=mix(1.0,0.96+0.08*tNoise(vTu*40.0),near); tH=(1.0-t)*0.008*near; tRough=0.86; }
        else if(st<2.5){ float d=abs(fract(u/0.42+0.5)-0.5)*0.42; float rib=1.0-smoothstep(0.012,0.02+fw.x,d); c*=mix(1.0,1.0-0.28*rib+0.14*(1.0-smoothstep(0.03,0.06+fw.x,d))*(1.0-rib),mid); tH=rib*0.025*near; tRough=0.42; }
        else { float g=tGroove(u,1.0,0.01,fw.x)*tGroove(v,8.0,0.01,fw.y); c*=mix(0.9,1.0,mix(1.0,g,mid)); float w=tFbm(vTu*0.7+s); c*=0.91+0.16*w; c*=mix(1.0,0.97+0.06*tNoise(vTu*30.0),near); tRough=0.9; }
        diffuseColor.rgb=c;`,
    },
  );
}

/** 塗装・樹脂・コンクリートの小さな部品（頂点の色） */
export function paintMaterial(): THREE.MeshStandardMaterial {
  return patterned(
    { color: '#ffffff', vertexColors: true, roughness: 0.72 },
    {
      key: 'town-paint-1',
      vPars: 'varying vec3 vTp;',
      vMain: '#ifdef USE_INSTANCING\nvTp=(instanceMatrix*vec4(transformed,1.0)).xyz;\n#else\nvTp=transformed;\n#endif',
      fPars: 'varying vec3 vTp;',
      color: 'float n=tNoise(vTp.xz*2.3+vTp.y*1.7)*0.6+tNoise(vTp.xy*9.0+vTp.z*7.0)*0.4; diffuseColor.rgb*=0.94+0.12*n;',
    },
  );
}

/** コンクリートブロックの塀: 40 × 20 cm の目地 */
export function blockMaterial(): THREE.MeshStandardMaterial {
  return patterned(
    { color: '#ffffff', vertexColors: true, roughness: 0.95 },
    {
      key: 'town-block-1',
      vPars: 'attribute vec2 aUv; varying vec2 vTu;',
      vMain: 'vTu=aUv;',
      fPars: 'varying vec2 vTu;',
      color: `
        vec2 fw=fwidth(vTu)+1e-4; float aa=max(fw.x,fw.y); float mid=1.0-smoothstep(0.03,0.12,aa); float near=1.0-smoothstep(0.01,0.05,aa);
        float row=floor(vTu.y/0.2); float x=vTu.x+mod(row,2.0)*0.2; float g=tGroove(vTu.y,0.2,0.006,fw.y)*tGroove(x,0.4,0.006,fw.x);
        float r=tHash(vec2(row,floor(x/0.4))); vec3 c=diffuseColor.rgb*(0.86+0.24*tFbm(vTu*1.1));
        c*=mix(1.0,0.94+0.1*r,mid)*mix(0.84,1.0,mix(1.0,g,mid)); float n=tNoise(vTu*60.0); c*=mix(1.0,0.93+0.14*n,near);
        c*=mix(0.8,1.0,smoothstep(0.0,0.5,vTu.y)); tH=(g*0.006+n*0.002)*near; diffuseColor.rgb=c;`,
    },
  );
}

/** 窓ガラス: 暗い室内か、レースのカーテン（頂点の色の明るさ）に、空の映り込み。uv = (窓の左端からの m, 下端からの m) */
export function glassMaterial(): THREE.MeshStandardMaterial {
  return patterned(
    { color: '#ffffff', vertexColors: true, roughness: 0.05, envMapIntensity: 2.8 },
    {
      key: 'town-glass-3',
      vPars: 'attribute vec2 aUv; varying vec2 vTu;',
      vMain: 'vTu=aUv;',
      fPars: 'varying vec2 vTu;',
      color: `
        vec3 c=diffuseColor.rgb; float cur=smoothstep(0.08,0.2,c.g); /* カーテンの無いガラスは、空の色をうっすら帯びる（黒い穴に見せない） */ c=mix(c,vec3(0.17,0.225,0.29),0.6*(1.0-cur)); float fw=fwidth(vTu.x)+1e-4; float mid=1.0-smoothstep(0.02,0.08,fw);
        /* カーテンのひだと、上ほど暗い室内 */
        float fold=0.5+0.5*sin(vTu.x*62.0+2.2*sin(vTu.x*9.0)); c*=mix(1.0,mix(0.88,0.72+0.36*fold,mid),cur); c*=mix(1.0,0.8,cur*smoothstep(0.6,2.0,vTu.y));
        diffuseColor.rgb=c;`,
    },
  );
}

export interface GroundTextures {
  /** R 道の端までの距離, G 歩道の幅, B 敷地までの距離, A 白線を引く強さ */
  field: THREE.DataTexture;
  /** 地面の色（影・建物を除いた写真）と、A = 緑の強さ */
  ground: THREE.DataTexture;
  /** 建物の足元の暗さ */
  contact: THREE.DataTexture;
  /** field・contact の範囲の半分 (m) */
  half: number;
  photo: { west: number; east: number; south: number; north: number };
}

/** 距離を 0..255 に入れるときの幅 (m) */
export const FIELD_SPAN = 6.4;

/**
 * 地面: 実測の道路縁までの距離から、舗装・側溝・歩道・縁石・外側線を塗り分ける。道以外は、写真から影と建物を除いた色に、
 * 舗装・土・草のざらつきを足す。地形の形（日照の計算に使う面）はそのままで、材料だけを替える
 */
export function groundMaterial(t: GroundTextures, far: THREE.Color): THREE.MeshStandardMaterial {
  return patterned(
    { color: '#ffffff', roughness: 0.95 },
    {
      key: 'town-ground-7',
      uniforms: {
        uField: { value: t.field },
        uGround: { value: t.ground },
        uContact: { value: t.contact },
        uHalf: { value: t.half },
        uFar: { value: far },
        uPhoto: { value: new THREE.Vector4(t.photo.west, t.photo.south, t.photo.east - t.photo.west, t.photo.north - t.photo.south) },
      },
      vPars: 'varying vec3 vGw;',
      vMain: 'vGw=(modelMatrix*vec4(transformed,1.0)).xyz;',
      fPars: `${FAR} varying vec3 vGw; uniform sampler2D uField,uGround,uContact; uniform float uHalf; uniform vec4 uPhoto; uniform vec3 uFar;`,
      color: `
        vec2 en=vec2(vGw.x,-vGw.z); vec2 fuv=en/(2.0*uHalf)+0.5; float inF=step(abs(fuv.x-0.5),0.4985)*step(abs(fuv.y-0.5),0.4985);
        vec4 F=texture2D(uField,fuv); float d=mix(-6.0,F.r,inF); float walk=F.g*inF; float site=mix(6.0,F.b,inF); float lines=F.a*inF;
        /* 種類の地図。ます目の角が出ないよう、境をわずかに揺らす */
        vec2 wob=vec2(tNoise(en*0.9+3.0),tNoise(en*0.9+41.0))+0.5*vec2(tNoise(en*3.7+9.0),tNoise(en*3.7+77.0))-0.75;
        vec2 guv=(en+wob*0.9-uPhoto.xy)/uPhoto.zw;
        vec4 G=texture2D(uGround,clamp(guv,0.002,0.998)); vec3 base=G.rgb;
        /* 写真の外は、写真の平均の色へなじませる */
        vec2 qf=abs(guv-0.5); float outP=smoothstep(0.47,0.498,max(qf.x,qf.y)); base=mix(base,farTown(vGw.xz,uFar),outP); G.a*=1.0-outP;
        float aa=max(length(vec2(dFdx(en.x),dFdy(en.x))),length(vec2(dFdx(en.y),dFdy(en.y))))+1e-4;
        float near=1.0-smoothstep(0.012,0.07,aa); float mid=1.0-smoothstep(0.06,0.4,aa); float ad=fwidth(d)+0.012;
        float big=tFbm(en*0.23), med=tFbm(en*1.3+4.0), fine=tNoise(en*31.0)*0.5+tNoise(en*73.0)*0.5;
        /* --- 敷地と庭: 写真の色 + ざらつき --- */
        float mx=max(base.r,max(base.g,base.b)), mn=min(base.r,min(base.g,base.b)); float sat=(mx-mn)/max(mx,1e-3);
        float grass=smoothstep(0.3,0.75,G.a); float soil=(1.0-grass)*smoothstep(0.10,0.24,sat);
        vec3 c=base*(0.9+0.2*med);
        float speck=mix(0.5,fine,near);
        vec3 pave=c*(0.88+0.24*speck);
        /* 砂利・土: 小石の粒と、ところどころの草 */
        float stone=mix(0.5,tNoise(en*19.0)*0.5+tNoise(en*41.0)*0.5,mid); vec3 dirt=c*(0.72+0.22*speck+0.34*stone);
        float weed=smoothstep(0.60,0.74,tNoise(en*0.55+19.0)*0.7+tNoise(en*2.6)*0.3);
        float blade=mix(0.5,tNoise(vec2(en.x*57.0+en.y*21.0,en.y*63.0-en.x*17.0))*0.6+tNoise(en*22.0)*0.4,mid);
        vec3 turf=mix(c,vec3(0.17,0.225,0.10),0.55)*(0.55+0.9*blade);
        c=mix(pave,mix(dirt,turf,weed*0.6),soil); c=mix(c,turf,grass);
        tH=(fine*0.004*(1.0-grass)+blade*0.03*grass+soil*tNoise(en*14.0)*0.01)*near;
        /* --- 仮の敷地: 静かな整地 --- */
        float inS=smoothstep(0.02,-0.02,site); vec3 lot=vec3(0.50,0.46,0.39)*(0.93+0.1*med)*(0.93+0.14*speck); c=mix(c,lot,inS);
        /* --- 道 --- */
        float rd=smoothstep(-ad,ad,d);
        if(rd>0.0){
          float lum=dot(base,vec3(0.3,0.59,0.11));
          vec3 asp=mix(vec3(0.262,0.27,0.28),vec3(lum),0.2)*(0.92+0.17*big);
          float patchN=smoothstep(0.60,0.64,tNoise(en*0.17+11.0)); asp*=1.0-0.13*patchN;
          float crack=1.0-smoothstep(0.0,0.02+aa*0.6,abs(tFbm(en*0.62+2.0)-0.5)*0.42); asp*=1.0-0.09*crack*mid*(1.0-patchN);
          float gr=mix(0.5,tNoise(en*88.0)*0.55+tNoise(en*170.0)*0.45,near); asp*=0.8+0.4*gr; tH=mix(tH,gr*0.004*near,rd);
          float e=d-walk;
          vec3 con=vec3(0.36,0.355,0.335)*(0.88+0.16*med)*(0.93+0.14*speck);
          vec3 road=asp;
          if(walk<0.3){
            /* 側溝（幅 45 cm のコンクリート）と、継ぎ目の影 */
            float gut=1.0-smoothstep(0.45-ad*0.6,0.45+ad*0.6,d); road=mix(road,con,gut);
            road*=1.0-0.4*(1.0-smoothstep(0.012,0.018+ad,abs(d-0.45)))*mix(0.35,1.0,mid);
            road*=1.0-0.3*(1.0-smoothstep(0.02,0.03+ad,abs(d-0.03)))*mid;
            float ln=lines*(1.0-smoothstep(0.065,0.065+ad,abs(d-0.78)));
            float wear=0.62+0.38*smoothstep(0.3,0.62,med+0.25*(gr-0.5)); road=mix(road,vec3(0.74,0.74,0.71),ln*wear);
          } else {
            vec2 b=vec2(en.x*0.8+en.y*0.6,en.y*0.8-en.x*0.6); float tl=tGroove(b.x,0.3,0.004,aa)*tGroove(b.y,0.3,0.004,aa);
            vec3 pv=vec3(0.43,0.405,0.37)*(0.86+0.2*mix(0.5,tHash(floor(b/0.3)),mid))*(0.9+0.14*med)*mix(1.0,mix(0.75,1.0,tl),near);
            float side=1.0-smoothstep(-ad,ad,e); road=mix(road,pv,side);
            float curb=1.0-smoothstep(0.08,0.08+ad,abs(e-0.08)); road=mix(road,con*1.12,curb);
            road*=1.0-0.4*(1.0-smoothstep(0.015,0.02+ad,abs(e-0.19)))*mid;
            float ln=lines*(1.0-smoothstep(0.075,0.075+ad,abs(e-0.62))); road=mix(road,vec3(0.74,0.74,0.71),ln*0.8);
          }
          c=mix(c,road,rd);
        }
        /* 建物の足元のかげり */
        c*=1.0-0.42*texture2D(uContact,fuv).r*inF;
        diffuseColor.rgb=c;`,
    },
  );
}

/** 電線: 画面での太さは 1 画素より細くできないので、実際の太さが 1 画素に足りない分を薄さで表す（遠くの線が黒い網にならない） */
export function wireMaterial(thick: boolean): { material: THREE.LineBasicMaterial; height: { value: number } } {
  const height = { value: 900 };
  const m = new THREE.LineBasicMaterial({ color: thick ? '#34363a' : '#46494d', transparent: true, depthWrite: false });
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uH = height;
    sh.uniforms.uDia = { value: thick ? 0.034 : 0.02 };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aFade; uniform float uH,uDia; varying float vA;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvA=aFade*clamp(uDia*projectionMatrix[1][1]*uH*0.5/max(gl_Position.w,0.1),0.0,0.85);');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vA;').replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.a*=vA;');
  };
  m.customProgramCacheKey = () => 'town-wire-2';
  return { material: m, height };
}

/** 影の地図に描く材料: 敷地と計画の家へ届く影は落とさない（推測の物の影で、日当たりを誤解させないため） */
export interface SiteGuard {
  /** 太陽の方向 */
  uSun: { value: THREE.Vector3 };
  /** 敷地と計画の家を囲む直方体（中心・半分の大きさ・向き cos, sin）。半分の大きさが 0 なら無し */
  uC: { value: THREE.Vector3 };
  uE: { value: THREE.Vector3 };
  uR: { value: THREE.Vector2 };
}
export function siteGuard(): SiteGuard {
  return { uSun: { value: new THREE.Vector3(0, 1, 0) }, uC: { value: new THREE.Vector3() }, uE: { value: new THREE.Vector3() }, uR: { value: new THREE.Vector2(1, 0) } };
}

/** 点 p から太陽と反対へ延びる影の筋が、直方体に当たるか（シェーダーと同じ式。点検・テスト用） */
export function shadowHitsGuard(g: SiteGuard, p: THREE.Vector3): boolean {
  const e = g.uE.value;
  if (e.x <= 0) return false;
  const { x: co, y: si } = g.uR.value;
  const r = (v: THREE.Vector3) => [v.x * co + v.z * si, v.y, -v.x * si + v.z * co];
  const o = r(p.clone().sub(g.uC.value));
  const d = r(g.uSun.value.clone().negate());
  const h = [e.x, e.y, e.z];
  let t0 = 0;
  let t1 = 1e6;
  for (let k = 0; k < 3; k++) {
    if (Math.abs(d[k]) < 1e-6) {
      if (Math.abs(o[k]) > h[k]) return false;
      continue;
    }
    const a = (-h[k] - o[k]) / d[k];
    const b = (h[k] - o[k]) / d[k];
    t0 = Math.max(t0, Math.min(a, b));
    t1 = Math.min(t1, Math.max(a, b));
  }
  return t1 >= t0;
}

export function guardedDepthMaterial(g: SiteGuard): THREE.MeshDepthMaterial {
  const m = new THREE.MeshDepthMaterial();
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, { uGSun: g.uSun, uGC: g.uC, uGE: g.uE, uGR: g.uR });
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vGp;')
      .replace('#include <project_vertex>', '#include <project_vertex>\n{ vec4 q=vec4(transformed,1.0);\n#ifdef USE_INSTANCING\nq=instanceMatrix*q;\n#endif\nvGp=(modelMatrix*q).xyz; }');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vGp; uniform vec3 uGSun,uGC,uGE; uniform vec2 uGR;\nvec3 gRot(vec3 v){ return vec3(v.x*uGR.x+v.z*uGR.y, v.y, -v.x*uGR.y+v.z*uGR.x); }')
      .replace(
        'vec4 diffuseColor = vec4( 1.0 );',
        `vec4 diffuseColor = vec4( 1.0 );
        if(uGE.x>0.0){ vec3 o=gRot(vGp-uGC), d=gRot(-uGSun); d+=vec3(lessThan(abs(d),vec3(1e-6)))*1e-6; vec3 a=(-uGE-o)/d, b=(uGE-o)/d; vec3 lo=min(a,b), hi=max(a,b);
          float t0=max(max(lo.x,lo.y),max(lo.z,0.0)), t1=min(hi.x,min(hi.y,hi.z)); if(t1>=t0) discard; }`,
      );
  };
  m.customProgramCacheKey = () => 'town-guard-1';
  return m;
}

/** 葉のカード: 裏からも光が透けて見えるように、裏面も表と同じ向きの法線で照らす */
export function leafMaterial(map: THREE.Texture, color: string): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ map, color, alphaTest: 0.42, side: THREE.DoubleSide, roughness: 0.85, vertexColors: true });
  m.onBeforeCompile = (sh) => {
    // 樹冠の外向きの法線をそのまま使う（カードの裏でひっくり返さない）
    sh.fragmentShader = sh.fragmentShader.replace('#include <normal_fragment_begin>', 'vec3 normal = normalize( vNormal );\nvec3 nonPerturbedNormal = normal;\nfloat faceDirection = 1.0;');
  };
  m.customProgramCacheKey = () => 'town-leaf-1';
  return m;
}

/** 地形の外の、はるか先の地面: 写真の平均の色に、街区くらいの大きさのむら。霞に溶ける */
export function farGroundMaterial(color: THREE.Color): THREE.MeshStandardMaterial {
  return patterned(
    { color, roughness: 1 },
    {
      key: 'town-far-6',
      vPars: 'varying vec3 vGw;',
      vMain: 'vGw=(modelMatrix*vec4(transformed,1.0)).xyz;',
      fPars: `${FAR} varying vec3 vGw;`,
      color: `diffuseColor.rgb=farTown(vGw.xz, diffuseColor.rgb);`,
    },
  );
}
