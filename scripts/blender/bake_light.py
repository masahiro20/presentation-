"""
光を焼く（スイッチ bakedLight）: 画面の 3D が書き出した依頼（light.glb ＋ light.json）から、光だけの画像を Blender の Cycles で作る。

  python bake_light.py light.glb light.json out.light [画素ごとの計算の回数（既定: GPU 192、CPU 96）]
  （pip の bpy、または blender -b --factory-startup -P bake_light.py -- … のどちらでも動く）

作るもの（out.light。1 つのファイル）:
  - 光の画像（EXR・半精度）: 面が受ける光 ÷ 円周率。素材の色は掛けない。太陽の直射は入れない（画面の側の影で描く）
  - 部屋の中の「光の点」: 0.3m ごとに、6 つの向きから受ける光（家具・小さい部材を照らす）
  - 依頼書の照合値・条件

太陽の直射の外し方: 「全部」から「直射だけ」を引くと、日だまりの縁に引き残りの線が出る。代わりに 3 回に分けて足す。
  1 回目 = 太陽・空・照明を点けて、はね返った光だけ（INDIRECT）
  2 回目 = 照明だけから直接届く光、3 回目 = 空だけから直接届く光（DIRECT）
"""
import bpy, json, math, os, struct, sys, time
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from light_scene import add_lamps, add_sun, add_world, to_b, use_gpu

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else sys.argv[1:]
if len(argv) < 3:
    print(__doc__); sys.exit(1)
glb, jobfile, outfile = argv[:3]
SAMPLES = int(argv[3]) if len(argv) > 3 else 0
T0 = time.time()
def say(*a): print('[光]', f'{time.time() - T0:6.1f}秒', *a, flush=True)

job = json.load(open(jobfile, encoding='utf-8'))
cond, lay, grid = job['conditions'], job['layout'], job['grid']
W, H = lay['width'], lay['height']

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
bpy.ops.import_scene.gltf(filepath=glb)

# ---- 材料: 光の色だけ（拡散）。ガラスは光を通す板、型板ガラスは光を散らす板、葉は半分すける板 ----
atlas = bpy.data.images.new('atlas', W, H, alpha=True, float_buffer=True, is_data=True)
GN = [n for n in grid['n']]
NP = GN[0] * GN[1] * GN[2]
GW = 6 * GN[0]; GH = GN[1] * GN[2]
SUB = 2                                          # 光の点 1 つの面を 2×2 画素で焼いて平均する
gimg = bpy.data.images.new('grid', GW * SUB, GH * SUB, alpha=True, float_buffer=True, is_data=True)

strip = []       # 間接照明の光る帯の強さ（空だけを計算する回は 0 にする）
def material(name, kind, color, image):
    m = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    m.use_nodes = True; nt = m.node_tree; nt.nodes.clear()
    out = nt.nodes.new('ShaderNodeOutputMaterial')
    d = nt.nodes.new('ShaderNodeBsdfDiffuse'); d.inputs['Color'].default_value = (*color, 1)
    sh = d
    if kind == 'glass':
        sh = nt.nodes.new('ShaderNodeBsdfTransparent'); sh.inputs['Color'].default_value = (cond['glass'],) * 3 + (1,)
    elif kind == 'frosted':
        sh = nt.nodes.new('ShaderNodeBsdfTranslucent'); sh.inputs['Color'].default_value = (cond['glass'] * 0.85,) * 3 + (1,)
    elif kind == 'leaf':
        tr = nt.nodes.new('ShaderNodeBsdfTransparent'); mx = nt.nodes.new('ShaderNodeMixShader'); mx.inputs['Fac'].default_value = 0.45
        nt.links.new(tr.outputs[0], mx.inputs[1]); nt.links.new(d.outputs[0], mx.inputs[2]); sh = mx
    if name == 'f.cove' and cond.get('strip'):       # 間接照明の光る帯（それ自体が照明になる）
        em = nt.nodes.new('ShaderNodeEmission'); em.inputs['Color'].default_value = (*cond['strip']['color'], 1); em.inputs['Strength'].default_value = cond['strip']['radiance']; strip.append(em.inputs['Strength']); sh = em
    nt.links.new(sh.outputs[0], out.inputs['Surface'])
    t = nt.nodes.new('ShaderNodeTexImage'); t.image = image; nt.nodes.active = t
    return m

for name, spec in job['materials'].items():
    if name in bpy.data.materials: material(name, spec['kind'], spec['color'], atlas)

targets = [o for o in scene.objects if o.type == 'MESH' and o.name.startswith('T|')]
solids = [o for o in scene.objects if o.type == 'MESH']

# 裏返しの判定用に、全部の面を 1 つの探索木に（焼いた後に使う）
vs, fs = [], []
for o in solids:
    if job['materials'].get(o.data.materials[0].name, {}).get('kind') != 'diffuse': continue
    base = len(vs); mw = o.matrix_world
    vs += [mw @ v.co for v in o.data.vertices]; fs += [[base + i for i in p.vertices] for p in o.data.polygons]
tree = BVHTree.FromPolygons(vs, fs)

bpy.ops.object.select_all(action='DESELECT')
for o in targets: o.select_set(True)
bpy.context.view_layer.objects.active = targets[0]
bpy.ops.object.join()
target = bpy.context.view_layer.objects.active
say('形を読みました', len(fs), '面 / 画像', W, '×', H, '/ 光の点', NP)

# ---- 部屋の中の「光の点」: 1mm の小さな面を 6 つの向きに。ほかの面へは影も照り返しも出さない ----
AXES = [(1, 0, 0), (-1, 0, 0), (0, 1, 0), (0, -1, 0), (0, 0, 1), (0, 0, -1)]   # 画面の座標の向き
gv, gf, guv = [], [], []
e = 0.0005
for iz in range(GN[2]):
    for iy in range(GN[1]):
        for ix in range(GN[0]):
            p = [grid['min'][k] + grid['step'] * i for k, i in enumerate((ix, iy, iz))]
            for a, ax in enumerate(AXES):
                n = to_b(ax); c = to_b(p) + n * 0.002
                u = n.orthogonal().normalized(); v = n.cross(u)
                b = len(gv); gv += [c - u * e - v * e, c + u * e - v * e, c + u * e + v * e, c - u * e + v * e]; gf.append((b, b + 1, b + 2, b + 3))
                x, y = a * GN[0] + ix, iz * GN[1] + iy
                guv += [(x / GW, y / GH), ((x + 1) / GW, y / GH), ((x + 1) / GW, (y + 1) / GH), (x / GW, (y + 1) / GH)]
me = bpy.data.meshes.new('probes'); me.from_pydata(gv, [], gf); uvl = me.uv_layers.new(name='UVMap')
uvl.data.foreach_set('uv', np.array(guv, dtype=np.float32).ravel())
probes = bpy.data.objects.new('probes', me); scene.collection.objects.link(probes)
me.materials.append(material('probe', 'diffuse', (0.5, 0.5, 0.5), gimg))
for k in ('visible_diffuse', 'visible_glossy', 'visible_transmission', 'visible_shadow', 'visible_volume_scatter'): setattr(probes, k, False)

# ---- 光（太陽・空・照明）は light_scene.py ----
sun = add_sun(scene, cond); lamps = add_lamps(scene, cond); world = add_world(scene, cond)

# ---- 焼く ----
scene.render.engine = 'CYCLES'; cy = scene.cycles
cy.device = use_gpu(say)
if not SAMPLES: SAMPLES = 192 if cy.device == 'GPU' else 96
cy.samples = SAMPLES; cy.use_adaptive_sampling = False; cy.use_denoising = False
cy.max_bounces = 8; cy.diffuse_bounces = 7; cy.glossy_bounces = 1; cy.transmission_bounces = 4; cy.transparent_max_bounces = 12
cy.caustics_reflective = cy.caustics_refractive = False; cy.sample_clamp_indirect = 5 * max(0.05, cond['sky']['e'])
scene.render.bake.margin = 0; scene.render.bake.use_clear = True

def bake(obj, image, filt):
    bpy.ops.object.select_all(action='DESELECT'); obj.select_set(True); bpy.context.view_layer.objects.active = obj
    bpy.ops.object.bake(type='DIFFUSE', pass_filter=filt, margin=0, use_clear=True)
    w, h = image.size; a = np.empty(w * h * 4, dtype=np.float32); image.pixels.foreach_get(a)
    return a.reshape(h, w, 4).copy()

lum = lambda a: a @ np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)
def box(a, r):
    """(2r+1) 角の平均"""
    for ax in (0, 1):
        c = np.cumsum(np.pad(a, [(r + 1, r) if k == ax else (0, 0) for k in (0, 1)], mode='edge'), axis=ax, dtype=np.float64); n = a.shape[ax]
        a = ((np.take(c, np.arange(n) + 2 * r + 1, ax) - np.take(c, np.arange(n), ax)) / (2 * r + 1)).astype(np.float32)
    return a

def calm(a, ok):
    """
    まれに届く強い光の粒（窓の光が、戸のすき間を通って暗い部屋に入った道すじなど）を、まわりにならす。
    光の量は変えない: とび抜けた分を取り出し、40cm 角に配り直す。そのままだと、ノイズ除去のあとに「しみ」が残る
    """
    L = lum(a); w = ok.astype(np.float32); m = box(L * w, 6) / np.maximum(box(w, 6), 1e-6)
    for _ in range(3): m = box(np.minimum(L, 3 * m) * w, 6) / np.maximum(box(w, 6), 1e-6)
    keep = np.minimum(1, (12 * m + 1e-9) / np.maximum(L, 1e-9))[..., None] * ok[..., None]
    rest = a * (1 - keep) * ok[..., None]; n = np.maximum(box(w, 10), 1e-6)
    return a * keep + np.stack([box(rest[..., k], 10) / n for k in range(3)], -1) * ok[..., None]

def both(obj, image):
    """太陽の直射を除いた光。はね返り・空・照明を別々に計算して足す（小さな照明の光が、空の計算の粒に埋もれない）"""
    a = bake(obj, image, {'INDIRECT'}); out = a[..., :3]
    if obj is target: out = calm(out, a[..., 3] > 0.5) if not os.environ.get('RAW') else out
    if sun: sun.hide_render = True
    if lamps or strip:
        scene.world = None; out += bake(obj, image, {'DIRECT'})[..., :3]; scene.world = world
        for l in lamps: l.hide_render = True
        for e in strip: e.default_value = 0
    out += bake(obj, image, {'DIRECT'})[..., :3]
    for e in strip: e.default_value = cond['strip']['radiance']
    for l in lamps + ([sun] if sun else []): l.hide_render = False
    return out, a[..., 3] > 0.5

# 検査用（scripts/audit/lightBox.mjs）: 同じ場面をカメラから描いた正解の絵（階調を付ける前の値）を残す
if os.environ.get('REF_CAM'):
    c = json.load(open(os.environ['REF_CAM'])); probes.visible_camera = False
    cd = bpy.data.cameras.new('ref'); co = bpy.data.objects.new('ref', cd); scene.collection.objects.link(co); scene.camera = co
    cd.sensor_fit = 'VERTICAL'; cd.angle_y = math.radians(c['fov']); cd.clip_start = 0.02; co.location = to_b(c['pos'])
    co.rotation_euler = (to_b(c['target']) - to_b(c['pos'])).to_track_quat('-Z', 'Y').to_euler()
    scene.render.resolution_x, scene.render.resolution_y, scene.render.resolution_percentage = c['w'], c['h'], 100
    cy.samples = 384; f = os.path.abspath(outfile) + '_ref.exr'; scene.render.filepath = f
    scene.render.image_settings.file_format = 'OPEN_EXR'; scene.render.image_settings.color_depth = '32'; scene.view_settings.view_transform = 'Raw'
    bpy.ops.render.render(write_still=True); cy.samples = SAMPLES
    r = bpy.data.images.load(f); r.colorspace_settings.name = 'Non-Color'; q = np.empty(c['w'] * c['h'] * 4, np.float32); r.pixels.foreach_get(q); os.remove(f)
    json.dump([round(float(x), 5) for x in q.reshape(c['h'], c['w'], 4)[::-1, :, :3].ravel()], open(outfile + '_ref.json', 'w'))
    say('正解の絵を描きました')

RAW = os.environ.get('RAW')     # 点検用: 計算したままの光を残し、後の手直しだけをやり直す
if RAW and os.path.exists(RAW): z_ = np.load(RAW); light, cover, gl = z_['light'], z_['cover'], z_['gl']
else:
    light, cover = both(target, atlas); say('壁や床の光を計算しました')
    gl, _ = both(probes, gimg); say('家具の光を計算しました')
    if RAW: np.savez(RAW, light=light, cover=cover, gl=gl)
if RAW: light = calm(light, cover)
# glTF の読み込みで上下が入れ替わった分を戻す（光の点は Blender の中で作ったので、そのまま）
light = light[::-1].copy(); cover = cover[::-1].copy()
gl = gl.reshape(GH, SUB, GW, SUB, 3).mean(axis=(1, 3))

# ---- 壁の中・家具の下など、裏側に埋もれた画素を見つけて、となりの正しい光で埋める（隅の黒ずみ・光漏れの線を防ぐ） ----
bad = np.zeros_like(cover); tested = 0
# 天井裏・壁の中など、光が全く届かない面（人からも見えない）。見える面のとなりに残すと、縁が黒くにじむ
DARK = 1e-3 * float(np.median(lum(light)[cover & (lum(light) > 0)]))
# 部屋の中の、見る位置（目の高さ・足元・天井の近く）
def inside(x, z, poly):
    hit = False
    for (x0, z0), (x1, z1) in zip(poly, poly[1:] + poly[:1]):
        if (z0 > z) != (z1 > z) and x < (x1 - x0) * (z - z0) / (z1 - z0) + x0: hit = not hit
    return hit
eyes = []
for r in job['rooms']:
    lo, hi = r['min'], r['max']; h = hi[1] - lo[1]; pts = []
    for fx, fz in ((.5, .5), (.2, .2), (.8, .8), (.2, .8), (.8, .2), (.5, .15), (.15, .5), (.85, .5), (.5, .85)):
        x, z = lo[0] + (hi[0] - lo[0]) * fx, lo[2] + (hi[2] - lo[2]) * fz
        if inside(x, z, r['poly']): pts += [to_b((x, lo[1] + h * k, z)) for k in (.62, .15, .93)]
    a_, b_ = to_b(lo), to_b(hi); eyes.append((min(a_.x, b_.x) - .25, max(a_.x, b_.x) + .25, min(a_.y, b_.y) - .25, max(a_.y, b_.y) + .25, lo[1] - .3, pts))
def hidden(p, n):
    """どの部屋の中からも見えない所（壁の中・天井裏・家具の裏や中）"""
    q = p + n * 0.006; near = False
    for x0, x1, y0, y1, z0, pts in eyes:
        if not (x0 < p.x < x1 and y0 < p.y < y1 and p.z > z0): continue
        near = True
        for e in pts:
            d = e - q
            if d.dot(n) <= 0: continue
            L = d.length
            if tree.ray_cast(q, d / L, L - 0.001)[0] is None: return False
    return near
def clean(img, ok, charts, first):
    """見えない所を、まわりの正しい光でなめらかに埋める（近くから順に、平均の範囲を広げていく）"""
    for c in charts:
        a = (slice(max(0, c['y'] - 3), c['y'] + c['h'] + 3), slice(max(0, c['x'] - 3), c['x'] + c['w'] + 3))
        o = ok[a]
        if not o.any() or o.all(): continue
        I = img[a].copy(); todo = ~o; w = o.astype(np.float32); r = first
        while todo.any():
            n = box(w, r); hit = todo & (n > 1e-6)
            for k in range(3): I[..., k][hit] = (box(np.where(o, img[a][..., k], 0), r) / np.maximum(n, 1e-9))[hit]
            todo &= ~hit; r *= 2
        img[a] = I
for c in lay['charts']:
    o, u, v, n = to_b(c['o']), to_b(c['u']), to_b(c['v']), to_b(c['n'])
    a = (slice(c['y'], c['y'] + c['h']), slice(c['x'], c['x'] + c['w'])); cv = cover[a]
    if not cv.any(): continue
    L = box(lum(light[a]) * cv, 1); hole = cv & (L < DARK)
    # 暗い所だけを調べる。見えない所が見つかったら、そのまわりも調べる
    todo = cv & ~hole & (L < 0.5 * np.percentile(L[cv], 80)); done = hole.copy()
    edge = hole.copy(); edge[1:] |= hole[:-1]; edge[:-1] |= hole[1:]; edge[:, 1:] |= hole[:, :-1]; edge[:, :-1] |= hole[:, 1:]
    todo |= edge & cv & ~hole
    while True:
        new = []
        for y, x in zip(*np.nonzero(todo & ~done)):
            tested += 1; done[y, x] = True
            if hidden(o + u * (x / c['d']) + v * (y / c['d']), n): hole[y, x] = True; new.append((y, x))
        if not new: break
        todo = np.zeros_like(cv)
        for y, x in new: todo[max(0, y - 1):y + 2, max(0, x - 1):x + 2] = True
        todo &= cv
    # 境目の画素は半分だけ隠れていて、部材との 2〜3mm のすき間の陰も残るので、2 画素ぶん余分に外す
    for _ in range(2):
        if hole.any() and not hole.all():
            g = hole.copy(); g[1:] |= hole[:-1]; g[:-1] |= hole[1:]; g[:, 1:] |= hole[:, :-1]; g[:, :-1] |= hole[:, 1:]; hole = g
    bad[a] = hole
if os.environ.get('DUMP'): np.savez_compressed(os.environ['DUMP'], light=light, cover=cover, bad=bad)   # 点検用
say('見えない所を調べました', int(bad.sum()), '/ 調べた', tested)

ok = cover & ~bad; light[~ok] = 0; clean(light, ok, lay['charts'], 4)

# ---- ノイズ除去（Blender の Open Image Denoise） ----
def denoise(a):
    h, w = a.shape[:2]
    im = bpy.data.images.new('dn', w, h, alpha=True, float_buffer=True, is_data=True)
    px = np.ones((h, w, 4), np.float32); px[..., :3] = a; im.pixels.foreach_set(px.ravel())
    dst = os.path.abspath(outfile) + '_dn.exr'
    s2 = bpy.data.scenes.new('dn'); s2.render.resolution_x, s2.render.resolution_y = w, h; s2.render.resolution_percentage = 100
    s2.render.image_settings.file_format = 'OPEN_EXR'; s2.render.image_settings.color_depth = '32'; s2.render.filepath = dst
    s2.render.compositor_device = 'CPU'   # 画面装置の無い機械でも動くように
    s2.view_settings.view_transform = 'Raw'; s2.render.engine = 'CYCLES'; s2.cycles.samples = 1
    s2.render.use_compositing = True
    cam = bpy.data.objects.new('c', bpy.data.cameras.new('c')); s2.collection.objects.link(cam); s2.camera = cam
    ct = bpy.data.node_groups.new('dn', 'CompositorNodeTree'); s2.compositing_node_group = ct
    ct.interface.new_socket('Image', in_out='OUTPUT', socket_type='NodeSocketColor')
    i = ct.nodes.new('CompositorNodeImage'); i.image = im
    d = ct.nodes.new('CompositorNodeDenoise'); o = ct.nodes.new('NodeGroupOutput')
    # 色と向きの手がかり。光だけの絵なので、どの面も無地で平ら。渡さないと、残ったざらつきを「素材の模様」と見なして残す
    def flat(name, value):
        m = bpy.data.images.new('dn_' + name, w, h, alpha=True, float_buffer=True, is_data=True)
        q = np.ones((h, w, 4), np.float32); q[..., :3] = value; m.pixels.foreach_set(q.ravel())
        n = ct.nodes.new('CompositorNodeImage'); n.image = m; ct.links.new(n.outputs['Image'], d.inputs[name])
    flat('Albedo', (a.sum(-1, keepdims=True) > 0) * np.float32(0.8)); flat('Normal', (0, 0, 1))
    ct.links.new(i.outputs['Image'], d.inputs['Image']); ct.links.new(d.outputs['Image'], o.inputs['Image'])
    bpy.ops.render.render(write_still=True, scene=s2.name)
    r = bpy.data.images.load(dst); r.colorspace_settings.name = 'Non-Color'; q = np.empty(w * h * 4, np.float32); r.pixels.foreach_get(q)
    os.remove(dst)
    return q.reshape(h, w, 4)[..., :3].copy()

if not os.environ.get('NO_DENOISE'):
    before = light.copy()
    try:
        light = np.maximum(0, denoise(light))
        if os.environ.get('DUMP'): np.savez_compressed(os.environ['DUMP'] + '2', light=light, cover=cover, bad=bad)
        m = ok & (lum(before) > 0)
        say('粒を取りました（平均の明るさの変化 %.2f%%）' % (100 * (lum(light)[m].mean() / lum(before)[m].mean() - 1)))
    except Exception as ex: say('ノイズ除去を飛ばしました', ex); light = before
    light[~ok] = 0; clean(light, ok, lay['charts'], 1)     # 縁は、きれいになった光でもう一度埋める

# ---- 光の点: 部材の中に入った点は、まわりの正しい点で埋める ----
G = gl.reshape(GN[2], GN[1], 6, GN[0], 3).transpose(0, 1, 3, 2, 4)      # z, y, x, 向き, 色
gok = np.zeros(G.shape[:3], bool)
DIRS = [Vector(d).normalized() for d in ((1, .1, .1), (-1, .1, .1), (.1, 1, .1), (.1, -1, .1), (.1, .1, 1), (.1, .1, -1))]
for iz in range(GN[2]):
    for iy in range(GN[1]):
        for ix in range(GN[0]):
            p = to_b([grid['min'][k] + grid['step'] * i for k, i in enumerate((ix, iy, iz))]); back = 0
            for d in DIRS:
                r = tree.ray_cast(p, d)
                if r[0] is not None and r[1].dot(d) > 0: back += 1
            gok[iz, iy, ix] = back < 2
say('光の点のうち使えるもの', int(gok.sum()), '/', NP)
g0 = G.copy(); okk = gok.copy()
for _ in range(8):
    if okk.all(): break
    s = np.zeros_like(g0); w = np.zeros(okk.shape, np.float32)
    for ax in range(3):
        for st in (1, -1):
            o2 = np.roll(okk, st, ax); idx = [slice(None)] * 3; idx[ax] = 0 if st == 1 else -1; o2[tuple(idx)] = False
            s += np.roll(g0, st, ax) * o2[..., None, None]; w += o2
    new = ~okk & (w > 0); g0[new] = s[new] / w[new][:, None, None]; okk |= new

# ---- 1 つのファイルに ----
tmp = outfile + '.exr'
im = bpy.data.images.new('out', W, H, alpha=False, float_buffer=True, is_data=True)
# 圧縮は値の大きさに応じて荒くなるので、いちばん暗い部屋が 0.5 前後になるよう持ち上げて書く（画面で割り戻す）
LIFT = float(np.clip(0.5 / max(1e-5, np.percentile(lum(light)[ok], 10)), 1, 4000)); LIFT = min(LIFT, 60000 / max(1e-3, float(light.max())))
px = np.ones((H, W, 4), np.float32); px[..., :3] = light * LIFT; im.pixels.foreach_set(px.ravel())
s = scene.render.image_settings; s.file_format = 'OPEN_EXR'; s.color_mode = 'RGB'; s.color_depth = '16'; s.exr_codec = 'DWAB'
im.file_format = 'OPEN_EXR'; scene.view_settings.view_transform = 'Raw'
im.save_render(tmp, scene=scene)
exr = open(tmp, 'rb').read(); os.remove(tmp)
# 光の点: 向き×高さを縦に積んだ 3 次元の並び（x, y, 向き×z）・半精度の 4 つ組
vol = np.ones((6 * GN[2], GN[1], GN[0], 4), np.float32)
for a in range(6):
    vol[a * GN[2]:(a + 1) * GN[2], :, :, :3] = g0[:, :, :, a, :]
    vol[a * GN[2]:(a + 1) * GN[2], :, :, 3] = gok   # 0 = 部材の中だったので、まわりから埋めた点
vol = vol.astype(np.float16).tobytes()
head = json.dumps({'version': cond['version'], 'fingerprint': job['fingerprint'], 'conditions': cond, 'width': W, 'height': H, 'scale': lay['scale'], 'grid': grid, 'colors': {k: m['color'] for k, m in job['materials'].items()}, 'lift': LIFT, 'samples': SAMPLES, 'seconds': round(time.time() - T0, 1), 'device': cy.device, 'blender': bpy.app.version_string, 'exr': len(exr), 'vol': len(vol)}, ensure_ascii=False).encode()
head += b' ' * (-len(head) % 4)
with open(outfile, 'wb') as f:
    f.write(b'HLIT' + struct.pack('<I', len(head)) + head + vol + exr)
say('書き出しました', outfile, f'{os.path.getsize(outfile) / 1e6:.2f}MB')
