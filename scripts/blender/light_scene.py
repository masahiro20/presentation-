"""
光の場面の共通部分（bake_light.py = 光を焼く / hero_shot.py = 決めの 1 枚）。どちらも同じ太陽・空・照明・計算の設定を使い、明るさの物差しをそろえる。
"""
import bpy, math
import numpy as np
from mathutils import Vector

to_b = lambda v: Vector((v[0], -v[2], v[1]))   # 画面（Y が上）→ Blender（Z が上）

def add_sun(scene, cond):
    if cond['sun']['e'] <= 0: return None
    ld = bpy.data.lights.new('Sun', 'SUN'); ld.energy = cond['sun']['e']; ld.color = cond['sun']['color']; ld.angle = math.radians(0.53)
    sun = bpy.data.objects.new('Sun', ld); scene.collection.objects.link(sun)
    sun.rotation_euler = (-to_b(cond['sun']['dir'])).to_track_quat('-Z', 'Y').to_euler()
    return sun

def add_lamps(scene, cond):
    lamps = []
    for i, l in enumerate(cond['lamps']):
        down = l['kind'] == 'down'
        if l['kind'] == 'spot':
            ld = bpy.data.lights.new(f'L{i}', 'SPOT'); ld.energy = l['candela'] * 4 * math.pi; ld.color = l['color']
            ld.spot_size = math.radians(l['angle'] * 2); ld.spot_blend = 0.6; ld.shadow_soft_size = 0.04
            lo = bpy.data.objects.new(f'L{i}', ld); a, b = to_b(l['pos']), to_b(l['to']); lo.location = a
            lo.rotation_euler = (Vector(b) - Vector(a)).to_track_quat('-Z', 'Y').to_euler()
            scene.collection.objects.link(lo); lamps.append(lo); continue
        ld = bpy.data.lights.new(f'L{i}', 'AREA' if down else 'POINT')
        # ダウンライトは、住宅用の拡散タイプ（真下の光度 candela、斜めにもゆるく広がる）。壁の上の方まで光が届く
        ld.energy = l['candela'] * (math.pi if down else 4 * math.pi)
        ld.color = l['color']
        if down: ld.shape = 'DISK'; ld.size = 0.1
        else: ld.shadow_soft_size = 0.09
        lo = bpy.data.objects.new(f'L{i}', ld); lo.location = to_b(l['pos']); scene.collection.objects.link(lo); lamps.append(lo)
    return lamps

def add_world(scene, cond):
    """空: 地平線に近いほど明るい、晴れた日の空の形。下半分は、日の当たった地面の照り返し（形のある地面の外側だけに効く）"""
    world = bpy.data.worlds.new('World'); scene.world = world; world.use_nodes = True
    nt = world.node_tree; nt.nodes.clear()
    HOR, ZEN = 1.5, 0.75
    def horizontal(f, n=400):   # 半球の輝度 f(高さ) が、水平な面に与える照度
        s = (np.arange(n) + 0.5) / n
        return float(2 * math.pi * np.sum(f(s) * s) / n)
    k = cond['sky']['e'] / horizontal(lambda s: HOR + (ZEN - HOR) * s)
    sc = cond['sky']['color']
    ground = 0.2 * (cond['sun']['e'] * max(0, cond['sun']['dir'][1]) + cond['sky']['e']) / math.pi
    tc = nt.nodes.new('ShaderNodeTexCoord'); sep = nt.nodes.new('ShaderNodeSeparateXYZ'); nt.links.new(tc.outputs['Generated'], sep.inputs[0])
    ramp = nt.nodes.new('ShaderNodeMapRange'); ramp.inputs['From Min'].default_value = 0; ramp.inputs['From Max'].default_value = 1
    ramp.inputs['To Min'].default_value = HOR * k; ramp.inputs['To Max'].default_value = ZEN * k; nt.links.new(sep.outputs['Z'], ramp.inputs['Value'])
    col = nt.nodes.new('ShaderNodeVectorMath'); col.operation = 'SCALE'; col.inputs[0].default_value = sc; nt.links.new(ramp.outputs[0], col.inputs['Scale'])
    up = nt.nodes.new('ShaderNodeMath'); up.operation = 'GREATER_THAN'; up.inputs[1].default_value = 0; nt.links.new(sep.outputs['Z'], up.inputs[0])
    mix = nt.nodes.new('ShaderNodeMix'); mix.data_type = 'VECTOR'
    nt.links.new(up.outputs[0], mix.inputs[0]); mix.inputs[4].default_value = (ground,) * 3; nt.links.new(col.outputs[0], mix.inputs[5])
    bg = nt.nodes.new('ShaderNodeBackground'); nt.links.new(mix.outputs[1], bg.inputs['Color'])
    nt.links.new(bg.outputs[0], nt.nodes.new('ShaderNodeOutputWorld').inputs['Surface'])
    world.cycles.sampling_method = 'MANUAL'; world.cycles.sample_map_resolution = 256
    return world

def use_gpu(say):
    """使える画面装置の名前。無ければ 'CPU'"""
    import os
    if os.environ.get('CYCLES_DEVICE', '').upper() != 'GPU': return 'CPU'
    try:
        prefs = bpy.context.preferences.addons['cycles'].preferences
        for kind in ('OPTIX', 'CUDA', 'HIP', 'METAL', 'ONEAPI'):
            try:
                prefs.compute_device_type = kind; prefs.get_devices()
                if any(d.type == kind for d in prefs.devices):
                    for d in prefs.devices: d.use = d.type == kind
                    say('GPU', kind); return 'GPU'
            except Exception: continue
    except Exception as ex: say('GPU は使えないので CPU で計算します', ex)
    return 'CPU'
