"""
決めの 1 枚（スイッチ heroShot）: 画面が書き出した依頼（shot.glb ＋ shot.json）から、同じ形・カメラ・日時・素材で 1 枚を描く。

  python hero_shot.py shot.glb shot.json out.shot
  （pip の bpy、または blender -b --factory-startup -P hero_shot.py -- … のどちらでも動く）

- 光は bake_light.py と同じ（light_scene.py）。太陽・空・照明・光って見える器具を、別々の層に描く。
  → あとから、描き直さずに、それぞれの強さを変えられる（画面の側で現像する）
- 室内の側と屋外の側を別々の層に描く。明るさが 30 倍以上違うので、建築写真の重ね撮りと同じに、別々の露出で写す
- カメラから直接見える面の色・粗さ・向きは、画面が描いた絵を使う（割付・目地・木目が歩く画面と同じになる）
- 先に輪郭だけを描き、歩く画面の輪郭と重ねる。窓・戸・造作のずれが 2 画素を超えたら、絵は描かずに理由を返す
- 形は一切変えない。描き足さない

出力（.shot）: 'HSHT' ＋ 見出し（JSON）＋ 層ごとの EXR（半精度）
"""
import bpy, base64, json, math, os, struct, sys, time
import numpy as np
from mathutils import Quaternion, Vector
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from light_scene import add_lamps, add_sun, add_world, to_b, use_gpu

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else sys.argv[1:]
if len(argv) < 3: print(__doc__); sys.exit(1)
glb, jobfile, outfile = argv[:3]
T0 = time.time()
def say(*a): print('[絵]', f'{time.time() - T0:6.1f}秒', *a, flush=True)

job = json.load(open(jobfile, encoding='utf-8')); cond = job['conditions']; cam = job['camera']
SAMPLES = int(argv[3]) if len(argv) > 3 else job['samples']
W, H = cam['width'], cam['height']; IW, IH = job['imageSize']
tmp = os.path.abspath(outfile) + '_'

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
bpy.ops.import_scene.gltf(filepath=glb)

# ---- 画面が描いた絵 ----
def png(name):
    f = tmp + name + '.png'; open(f, 'wb').write(base64.b64decode(job['images'][name]))
    im = bpy.data.images.load(f); im.colorspace_settings.name = 'Non-Color'
    a = np.empty(IW * IH * 4, np.float32); im.pixels.foreach_get(a); bpy.data.images.remove(im); os.remove(f)
    return a.reshape(IH, IW, 4)[..., :3]           # 下の行から
def image(name, a):
    im = bpy.data.images.new(name, IW, IH, alpha=False, float_buffer=True, is_data=True)
    px = np.ones((IH, IW, 4), np.float32); px[..., :3] = a; im.pixels.foreach_set(px.ravel()); im.pack(); return im
albedo = png('albedo') ** 2.2
n = (np.round(png('normalHi') * 255) + png('normalLo')) / 255 * 2 - 1
d = png('dist'); dist = (d[..., 0] + d[..., 1] / 255 + d[..., 2] / 65025) * 256
IMG = {'albedo': image('albedo', np.clip(albedo, 0.0, 0.85)), 'rough': image('rough', png('rough')),
       'normal': image('normal', np.stack([n[..., 0], -n[..., 2], n[..., 1]], -1)), 'dist': image('dist', np.repeat(dist[..., None], 3, -1))}
say('依頼を読みました', len(scene.objects), '部品 /', f'{W}×{H}', SAMPLES, '回')

# ---- 材料 ----
def material(m, spec):
    m.use_nodes = True; nt = m.node_tree; nt.nodes.clear(); L = nt.links.new; N = nt.nodes.new
    out = N('ShaderNodeOutputMaterial'); lp = N('ShaderNodeLightPath'); eye = lp.outputs['Is Camera Ray']
    seg = spec['segment'].lstrip('#'); aov = N('ShaderNodeOutputAOV'); aov.aov_name = 'seg'
    aov.inputs['Color'].default_value = tuple(int(seg[i:i + 2], 16) / 255 for i in (0, 2, 4)) + (1,)
    kind = spec['kind']; avg = (*spec['color'], 1)
    if kind in ('glass', 'frosted'):
        t = cond['glass'] * (0.85 if kind == 'frosted' else 1)
        if kind == 'frosted': th = N('ShaderNodeBsdfTranslucent')
        else: th = N('ShaderNodeBsdfTransparent')
        th.inputs['Color'].default_value = (t, t, t, 1)
        # 映り込みは、カメラから直接見える所だけ。複層ガラスなので、1 枚の面の 2 倍ほど映る
        gl = N('ShaderNodeBsdfGlossy'); gl.inputs['Roughness'].default_value = 0.0 if kind == 'glass' else 0.25
        fr = N('ShaderNodeFresnel'); fr.inputs['IOR'].default_value = 1.5
        k = N('ShaderNodeMath'); k.operation = 'MULTIPLY_ADD'; k.use_clamp = True; L(fr.outputs[0], k.inputs[0]); k.inputs[1].default_value = 1.8; k.inputs[2].default_value = 0
        e = N('ShaderNodeMath'); e.operation = 'MULTIPLY'; L(k.outputs[0], e.inputs[0]); L(eye, e.inputs[1])
        mx = N('ShaderNodeMixShader'); L(e.outputs[0], mx.inputs['Fac']); L(th.outputs[0], mx.inputs[1]); L(gl.outputs[0], mx.inputs[2]); L(mx.outputs[0], out.inputs['Surface']); return
    uv = N('ShaderNodeTexCoord').outputs['Window']
    def tex(name):
        t = N('ShaderNodeTexImage'); t.image = IMG[name]; t.interpolation = 'Closest'; t.extension = 'EXTEND'; L(uv, t.inputs['Vector']); return t.outputs['Color']
    def pick(kind_, a, b):       # カメラから直接見えるとき b、ほかは a
        mx = N('ShaderNodeMix'); mx.data_type = kind_; L(eye, mx.inputs['Factor'])
        ia, ib, o = {'RGBA': (6, 7, 2), 'VECTOR': (4, 5, 1), 'FLOAT': (2, 3, 0)}[kind_]
        if hasattr(a, 'links'): L(a, mx.inputs[ia])
        else: mx.inputs[ia].default_value = a
        L(b, mx.inputs[ib]); return mx.outputs[o]
    b = N('ShaderNodeBsdfPrincipled'); b.inputs['IOR'].default_value = 1.5
    L(pick('RGBA', avg, tex('albedo')), b.inputs['Base Color'])
    rm = N('ShaderNodeSeparateColor'); L(tex('rough'), rm.inputs[0])
    L(pick('FLOAT', 0.7, rm.outputs[0]), b.inputs['Roughness']); L(pick('FLOAT', 0.0, rm.outputs[1]), b.inputs['Metallic'])
    L(pick('VECTOR', N('ShaderNodeNewGeometry').outputs['Normal'], tex('normal')), b.inputs['Normal'])
    sh = b.outputs[0]
    if m.name == 'f.cove' and cond.get('strip'):     # 間接照明の光る帯は、それ自体が部屋を照らす（照明の層）
        em = N('ShaderNodeEmission'); em.inputs['Color'].default_value = (*cond['strip']['color'], 1); em.inputs['Strength'].default_value = cond['strip']['radiance']; sh = em.outputs[0]
    elif spec['emission']:       # 光って見える器具。部屋を照らす光は照明の層が持つので、見た目の明るさだけ
        em = N('ShaderNodeEmission'); em.inputs['Color'].default_value = (*spec['emission'], 1); L(eye, em.inputs['Strength'])
        ad = N('ShaderNodeAddShader'); L(sh, ad.inputs[0]); L(em.outputs[0], ad.inputs[1]); sh = ad.outputs[0]
        m.cycles.emission_sampling = 'NONE'
    if kind == 'leaf':           # 葉の形の外側（画面では切り抜かれている所）は透ける。光の計算では、半分すける面
        cd = N('ShaderNodeCameraData'); sp = N('ShaderNodeSeparateColor'); L(tex('dist'), sp.inputs[0])
        ad = N('ShaderNodeMath'); ad.operation = 'ADD'; L(cd.outputs['View Distance'], ad.inputs[0]); ad.inputs[1].default_value = 0.03
        gt = N('ShaderNodeMath'); gt.operation = 'GREATER_THAN'; L(ad.outputs[0], gt.inputs[0]); L(sp.outputs[0], gt.inputs[1])
        mx = N('ShaderNodeMixShader'); L(pick('FLOAT', 0.45, gt.outputs[0]), mx.inputs['Fac'])
        tl = N('ShaderNodeBsdfTranslucent'); tl.inputs['Color'].default_value = avg; half = N('ShaderNodeMixShader'); half.inputs['Fac'].default_value = 0.35
        L(sh, half.inputs[1]); L(tl.outputs[0], half.inputs[2]); L(N('ShaderNodeBsdfTransparent').outputs[0], mx.inputs[1]); L(half.outputs[0], mx.inputs[2]); sh = mx.outputs[0]
    if kind == 'leafSolid':      # 1 枚ずつ形のある葉。裏へ光を少し通す
        tl = N('ShaderNodeBsdfTranslucent'); L(pick('RGBA', avg, tex('albedo')), tl.inputs['Color']); mx = N('ShaderNodeMixShader'); mx.inputs['Fac'].default_value = 0.35
        L(sh, mx.inputs[1]); L(tl.outputs[0], mx.inputs[2]); sh = mx.outputs[0]
    L(sh, out.inputs['Surface'])

cols = {k: bpy.data.collections.new(k) for k in ('in', 'out', 'glass', 'lights')}
for c in cols.values(): scene.collection.children.link(c)
for o in [o for o in scene.objects if o.type == 'MESH']:
    spec = job['materials'][o.data.materials[0].name]; o.lightgroup = 'lamp' if o.data.materials[0].name == 'f.cove' and cond.get('strip') else 'glow'
    for c in list(o.users_collection): c.objects.unlink(o)
    cols[spec['side']].objects.link(o)
    o['leaf'] = spec['kind'].startswith('leaf')
for name, spec in job['materials'].items():
    if name in bpy.data.materials: material(bpy.data.materials[name], spec)

# 壁の部品は、すき間が出ないよう数 mm 重ねてある。同じ面が 2 枚重なった帯は、影の計算が乱れて薄い線になる。
# 同じ平面で本当に重なっている面だけを、0.02mm ずつ前へ出して分ける（大きい面は動かさない。ふつうは 0.06mm 以内で、形は変わらない。
# 重なっていない面まで動かすと、角にすき間ができて、窓の見込みの縁がギザギザに光る）
planes, meshes = {}, []
for o in [*cols['out'].objects, *cols['in'].objects]:
    me = o.data; n = len(me.vertices)
    if n != 3 * len(me.polygons) or not me.materials[0].name.startswith(('ext.', 'int.')): continue
    c = np.empty(n * 3, np.float32); me.vertices.foreach_get('co', c); t = c.reshape(-1, 3, 3)
    nr = np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0]); nr /= np.maximum(np.linalg.norm(nr, axis=1, keepdims=True), 1e-12)
    d = (nr * t[:, 0]).sum(1); k = np.zeros(len(t), np.float32); meshes.append((me, c, t, nr, k)); i = 0
    while i < len(t):            # 続いた三角 2 つが同じ平面なら、1 枚の四角
        m = 2 if i + 1 < len(t) and nr[i] @ nr[i + 1] > 0.9999 and abs(d[i] - d[i + 1]) < 1e-4 else 1
        v_ = t[i:i + m].reshape(-1, 3)
        planes.setdefault((*np.round(nr[i], 2).tolist(), round(float(d[i]), 3)), []).append((v_.min(0), v_.max(0), k, i, m)); i += m
moved = 0
for key, q in planes.items():
    ax = [a for a in range(3) if a != int(np.argmax(np.abs(key[:3])))]
    q.sort(key=lambda e: -float(np.prod((e[1] - e[0])[ax])))
    lo = np.array([e[0][ax] for e in q]); hi = np.array([e[1][ax] for e in q]); rank = np.full(len(q), -1)
    for a, e in enumerate(q):
        hit = ((np.minimum(hi[:a], hi[a]) - np.maximum(lo[:a], lo[a])) > 1e-4).all(1); used = set(rank[:a][hit].tolist()); r_ = 0
        while r_ in used: r_ += 1
        rank[a] = r_; e[2][e[3]:e[3] + e[4]] = r_ * 0.00002; moved = max(moved, r_)
for me, c, t, nr, k in meshes:
    t += (nr * k[:, None])[:, None]; me.vertices.foreach_set('co', c); me.update()
say('重なった面を分けました（最大', round(moved * 0.02, 2), 'mm）')

# ---- 光（太陽・空・照明の 3 つの層） ----
sun = add_sun(scene, cond); lamps = add_lamps(scene, cond); world = add_world(scene, cond)
if sun: sun.lightgroup = 'sun'
for l in lamps:
    l.lightgroup = 'lamp'; l.visible_camera = False
world.lightgroup = 'sky'
GROUPS = ['sun', 'sky', 'lamp', 'glow']

# ---- カメラ（画面と同じ位置・向き・画角・シフト） ----
cd = bpy.data.cameras.new('cam'); co = bpy.data.objects.new('cam', cd); scene.collection.objects.link(co); scene.camera = co
cd.clip_start = 0.02; cd.clip_end = 2000; cd.sensor_fit = 'VERTICAL'; cd.angle_y = math.radians(cam['fovY'])
# 画面の投影は「画面の高さの半分 = 1」、Blender は「画面の長い辺 = 1」でずらす
cd.shift_y = cam['shiftY'] * 0.5 * (1 if cd.sensor_fit == 'VERTICAL' else H / max(W, H))
x, y, z, w = cam['quaternion']; r = Quaternion((math.sqrt(0.5), math.sqrt(0.5), 0, 0)) @ Quaternion((w, x, y, z))
co.location = to_b(cam['pos']); co.rotation_mode = 'QUATERNION'; co.rotation_quaternion = r
rd = scene.render; rd.resolution_x, rd.resolution_y, rd.resolution_percentage = W, H, 100
rd.engine = 'CYCLES'; cy = scene.cycles; cy.device = use_gpu(say); scene.view_settings.view_transform = 'Raw'
rd.film_transparent = True
s = rd.image_settings

def read(f, w_, h_):
    im = bpy.data.images.load(f); im.colorspace_settings.name = 'Non-Color'
    a = np.empty(w_ * h_ * 4, np.float32); im.pixels.foreach_get(a); bpy.data.images.remove(im); os.remove(f); return a.reshape(h_, w_, 4)

# ---- 1. 輪郭の照らし合わせ ----
def composite(src, pick_, w_, h_, denoise=False):
    """多層の EXR から 1 つの層を取り出す（denoise = ノイズ除去して）"""
    dst = tmp + 'c.exr'
    s2 = bpy.data.scenes.new('comp'); r2 = s2.render; r2.resolution_x, r2.resolution_y, r2.resolution_percentage = w_, h_, 100
    r2.image_settings.file_format = 'OPEN_EXR'; r2.image_settings.color_mode = 'RGBA'; r2.image_settings.color_depth = '32'; r2.filepath = dst
    r2.compositor_device = 'CPU'; s2.view_settings.view_transform = 'Raw'; r2.engine = 'CYCLES'; s2.cycles.samples = 1; r2.use_compositing = True
    c = bpy.data.objects.new('c', bpy.data.cameras.new('c')); s2.collection.objects.link(c); s2.camera = c
    ct = bpy.data.node_groups.new('comp', 'CompositorNodeTree'); s2.compositing_node_group = ct
    ct.interface.new_socket('Image', in_out='OUTPUT', socket_type='NodeSocketColor')
    i = ct.nodes.new('CompositorNodeImage'); i.image = src; i.layer = pick_[0]; o = ct.nodes.new('NodeGroupOutput'); link = ct.links.new
    if denoise:
        dn = ct.nodes.new('CompositorNodeDenoise'); link(i.outputs[pick_[1]], dn.inputs['Image']); link(i.outputs['Denoising Normal'], dn.inputs['Normal']); link(i.outputs['Denoising Albedo'], dn.inputs['Albedo']); link(dn.outputs['Image'], o.inputs['Image'])
    else: link(i.outputs[pick_[1]], o.inputs['Image'])
    bpy.ops.render.render(write_still=True, scene=s2.name)
    a = read(dst, w_, h_); bpy.data.scenes.remove(s2); bpy.data.node_groups.remove(ct); return a

def render_multi(name):
    f = tmp + name + '.exr'; s.media_type = 'MULTI_LAYER_IMAGE' if hasattr(s, 'media_type') else s.file_format
    s.file_format = 'OPEN_EXR_MULTILAYER'; s.color_depth = '32' if name == 'seg' else '16'; s.exr_codec = 'ZIP'; rd.filepath = f
    bpy.ops.render.render(write_still=True)
    im = bpy.data.images.load(f); im.colorspace_settings.name = 'Non-Color'; return im, f

vl = scene.view_layers[0]; vl.name = 'in'
a = vl.aovs.add(); a.name = 'seg'; a.type = 'COLOR'
leaves = [o for o in scene.objects if o.type == 'MESH' and o['leaf']]
for o in leaves: o.hide_render = True
keep = (rd.resolution_x, rd.resolution_y)
rd.resolution_x, rd.resolution_y = IW, IH
cy.samples = 1; cy.use_denoising = False; cy.pixel_filter_type = 'BOX'; cy.filter_width = 0.01; cy.max_bounces = 0; cy.use_adaptive_sampling = False
im, f = render_multi('seg'); mine = composite(im, ('in', 'seg'), IW, IH)[..., :3]; bpy.data.images.remove(im); os.remove(f)
theirs = png('segment')
rd.resolution_x, rd.resolution_y = keep
for o in leaves: o.hide_render = False
pal = np.array(sorted({tuple(int(m['segment'].lstrip('#')[i:i + 2], 16) for i in (0, 2, 4)) for m in job['materials'].values()} | {(0, 0, 0)}), np.float32) / 255
ids = lambda a: np.argmin(((a[:, :, None, :] - pal[None, None]) ** 2).sum(-1), -1)
A, B = ids(theirs), ids(mine)
def same_place(A, B):
    """
    2 つの部品の面が、まったく同じ位置に重なっている所は、画面と Blender で手前に出る方が違うことがある（見切りの天井と壁など）。
    画面で見えている部品の面が、Blender でも同じ位置（奥行きの差 2mm 以内）にあれば、ずれではないので、画面の側にそろえる
    """
    ys, xs = np.nonzero(A != B)
    if not len(ys) or len(ys) > 0.03 * A.size: return B
    from mathutils.bvhtree import BVHTree
    acc = {}
    for o in scene.objects:
        if o.type != 'MESH' or o['leaf']: continue
        me = o.data; n = len(me.vertices); c = np.empty(n * 3, np.float32); me.vertices.foreach_get('co', c); c = c.reshape(-1, 3) @ np.array(o.matrix_world.to_3x3()).T + np.array(o.matrix_world.translation)
        seg = job['materials'][me.materials[0].name]['segment'].lstrip('#'); key = int(np.argmin(((np.array([int(seg[i:i + 2], 16) / 255 for i in (0, 2, 4)], np.float32) - pal) ** 2).sum(-1)))
        v, f = acc.setdefault(key, ([], [])); base = sum(len(x) for x in v); v.append(c); me.calc_loop_triangles(); f += [(a + base, b + base, d + base) for a, b, d in (t.vertices for t in me.loop_triangles)]
    trees = {k: BVHTree.FromPolygons(np.concatenate(v).tolist(), f) for k, (v, f) in acc.items()}
    B = B.copy(); eye = to_b(cam['pos']); t = math.tan(math.radians(cam['fovY']) / 2); h_, w_ = A.shape
    for y_, x_ in zip(ys, xs):
        if A[y_, x_] not in trees or B[y_, x_] not in trees: continue
        d = r @ Vector((((x_ + .5) / w_ * 2 - 1) * t * w_ / h_, ((y_ + .5) / h_ * 2 - 1) * t + cam['shiftY'] * t, -1)); d.normalize()
        a, b = trees[A[y_, x_]].ray_cast(eye, d)[3], trees[B[y_, x_]].ray_cast(eye, d)[3]
        if a is not None and b is not None and abs(a - b) < 0.002: B[y_, x_] = A[y_, x_]
    return B
B = same_place(A, B)
def edges(q):
    e = np.zeros(q.shape, bool); e[:, :-1] |= q[:, :-1] != q[:, 1:]; e[:-1] |= q[:-1] != q[1:]; return e
def spread(e, r):
    for _ in range(r):
        g = e.copy(); g[1:] |= e[:-1]; g[:-1] |= e[1:]; g[:, 1:] |= e[:, :-1]; g[:, :-1] |= e[:, 1:]; g[1:, 1:] |= e[:-1, :-1]; g[:-1, :-1] |= e[1:, 1:]; g[1:, :-1] |= e[:-1, 1:]; g[:-1, 1:] |= e[1:, :-1]; e = g
    return e
ea, eb = edges(A), edges(B); K = IW // W                     # 出来上がりの画素で数える
far = {px: int((ea & ~spread(eb, px * K)).sum() + (eb & ~spread(ea, px * K)).sum()) for px in (1, 2, 4)}
total = int(ea.sum() + eb.sum())
out2 = (ea & ~spread(eb, 2 * K)) | (eb & ~spread(ea, 2 * K))
# 画面で見えないほど遠い細い物が、1 画素の中に出たり消えたりする点は数えない（かたまりだけを、ずれとみなす）
lump = spread(out2, 2 * K); rows = np.nonzero(out2)
cells = {}
for yy, xx in zip(*rows): cells.setdefault((yy // (8 * K), xx // (8 * K)), []).append((yy, xx))
big = [(k, len(v)) for k, v in cells.items() if len(v) >= 6 * K]
align = {'edges': total, 'over1': far[1], 'over2': far[2], 'over4': far[4], 'lumps': len(big), 'same': round(float((A == B).mean()) * 100, 3), 'limit': 2}
NAMES = {}
say('輪郭の照らし合わせ: 2画素を超えた所', far[2], '/', total, '点、かたまり', len(big), 'か所、塗り分けの一致', align['same'], '%')
def write(head, blobs):
    h = json.dumps({**head, 'width': W, 'height': H, 'align': align, 'record': job['record'], 'seconds': round(time.time() - T0, 1), 'device': cy.device, 'blender': bpy.app.version_string, 'samples': SAMPLES}, ensure_ascii=False).encode(); h += b' ' * (-len(h) % 4)
    with open(outfile, 'wb') as fo:
        fo.write(b'HSHT' + struct.pack('<I', len(h)) + h)
        for b_ in blobs: fo.write(b_)
if os.environ.get('DUMP'): np.savez_compressed(os.environ['DUMP'], a=A, b=B, out=out2)
if big and not os.environ.get('IGNORE_ALIGN'):
    spots = [{'x': int((k[1] + 0.5) * 8), 'y': int(H - (k[0] + 0.5) * 8), 'n': c} for k, c in sorted(big, key=lambda t: -t[1])[:20]]
    write({'refused': '歩く画面と輪郭が2画素を超えてずれた所があります', 'spots': spots, 'layers': []}, []); say('輪郭がずれているので、絵は描きませんでした'); sys.exit(0)

# ---- 2. 絵 ----
if cy.device == 'CPU': SAMPLES = min(SAMPLES, 128)   # CPU だけの PC でも 10 分ほどで終わるように
cy.samples = SAMPLES; cy.pixel_filter_type = 'BLACKMAN_HARRIS'; cy.filter_width = 1.5
cy.use_adaptive_sampling = True; cy.adaptive_threshold = 0.02 if SAMPLES > 200 else 0.06; cy.adaptive_min_samples = 16
cy.max_bounces = 8; cy.diffuse_bounces = 6; cy.glossy_bounces = 3; cy.transmission_bounces = 4; cy.transparent_max_bounces = 16
cy.caustics_reflective = cy.caustics_refractive = False; cy.sample_clamp_indirect = 5 * max(0.05, cond['sky']['e']); cy.blur_glossy = 0.5
layers = ['in', 'out'] if job['interior'] else ['in']
if len(layers) == 2: scene.view_layers.new('out')
for name in layers:
    v = scene.view_layers[name]; v.cycles.denoising_store_passes = True; v.use_pass_combined = True
    for g in GROUPS:
        if g not in [x.name for x in v.lightgroups]: v.lightgroups.add(name=g)
    lc = v.layer_collection.children
    if len(layers) == 2:
        # 反対の側は「抜き」にする（光の計算には残る）。ガラスの映り込みは室内の側の絵だけに入れる
        lc['out' if name == 'in' else 'in'].holdout = True
        if name == 'out': lc['glass'].exclude = True
# 昼の室内: 窓の外を室内より何十分の 1 も暗く写す（重ね撮り）ので、ガラスに薄く映る室内まで一緒に強めると、窓が白く霞む。
# 実際の昼の窓では外の明るさに負けて見えない映り込みなので、カメラからは映さない（光を弱める働きは残る）。夕景・夜は映す
if len(layers) == 2 and cond['tod'] in ('day', 'morning'):
    for o in cols['glass'].objects:
        if job['materials'][o.data.materials[0].name]['kind'] == 'glass': o.visible_camera = False

# 昼の室内は光の値が小さく（0.01 より下）、そのままだと「もう十分」と早く打ち切られ、床で跳ねた日の光が模様のようなムラになる。
# 小さい絵で明るさを測り、写した絵が 0.5 前後になるよう光を持ち上げて計算し、書き出すときに割り戻す
LIFT = 1.0
if job['interior']:
    keep = (rd.resolution_x, rd.resolution_y, cy.samples, cy.use_denoising)
    rd.resolution_x, rd.resolution_y = max(16, W // 12), max(16, H // 12); cy.samples = 24; cy.adaptive_threshold = 0.5
    im, f = render_multi('probe'); q = composite(im, ('in', 'Combined'), rd.resolution_x, rd.resolution_y); bpy.data.images.remove(im); os.remove(f)
    q = (q[..., :3] @ np.array([0.2126, 0.7152, 0.0722], np.float32))[q[..., 3] > 0.9]
    if q.size: LIFT = float(np.clip(0.5 / max(1e-5, np.median(q)), 1, 1e5))
    rd.resolution_x, rd.resolution_y, cy.samples, cy.use_denoising = keep; cy.adaptive_threshold = 0.02 if SAMPLES > 200 else 0.06
    for l in scene.objects:
        if l.type == 'LIGHT': l.data.energy *= LIFT
    for nd in world.node_tree.nodes:
        if nd.type == 'BACKGROUND': nd.inputs['Strength'].default_value *= LIFT
    if cond.get('strip') and 'f.cove' in bpy.data.materials:
        for nd in bpy.data.materials['f.cove'].node_tree.nodes:
            if nd.type == 'EMISSION': nd.inputs['Strength'].default_value *= LIFT
    cy.sample_clamp_indirect *= LIFT; say('輪郭が合ったので、光を計算しています', round(LIFT, 1), '倍で計算')
if cy.device == 'CPU': cy.use_guiding = True
im, f = render_multi('beauty'); say('光を計算しました')
blobs, info = [], []
s.media_type = 'IMAGE' if hasattr(s, 'media_type') else s.file_format
s.file_format = 'OPEN_EXR'; s.color_mode = 'RGB'; s.color_depth = '16'; s.exr_codec = 'DWAB'
def put(name, a):
    o = bpy.data.images.new('o', W, H, alpha=False, float_buffer=True, is_data=True); px = np.ones((H, W, 4), np.float32); px[..., :3] = a; o.pixels.foreach_set(px.ravel())
    t = tmp + 'o.exr'; o.save_render(t, scene=scene); b_ = open(t, 'rb').read(); os.remove(t); bpy.data.images.remove(o); blobs.append(b_); info.append({'name': name, 'bytes': len(b_)})
for name in layers:
    al = np.clip(composite(im, (name, 'Combined'), W, H)[..., 3], 0, 1); put(name + '.alpha', np.repeat(al[..., None], 3, -1))
    for g in GROUPS:
        if g == 'sun' and not sun or g == 'lamp' and not lamps and not cond.get('strip') or g == 'glow' and (name == 'out' or not any(m['emission'] for m in job['materials'].values())): continue
        put(f'{name}.{g}', np.maximum(0, composite(im, (name, 'Combined_' + g), W, H, denoise=g != 'glow')[..., :3]) / (1 if g == 'glow' else LIFT))
bpy.data.images.remove(im); os.remove(f)
small = albedo.reshape(H, K, W, K, 3).mean(axis=(1, 3)) if K > 1 else albedo
put('albedo', small)
write({'layers': info, 'interior': job['interior']}, blobs)
say('書き出しました', outfile, f'{os.path.getsize(outfile) / 1e6:.1f}MB')
