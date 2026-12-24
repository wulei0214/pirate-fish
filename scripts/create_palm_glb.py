# -*- coding: utf-8 -*-
"""Generate a reusable stylized palm tree GLB for the island scenes."""
import json
import math
import struct
from pathlib import Path

from create_boat_glb import Builder, MeshData, srgb

OUT_FILE = Path(__file__).resolve().parents[1] / 'public' / 'models' / 'environment' / 'palm-tree.glb'


def point_on_frond(angle, t):
    radius = 2.8 * t
    bend = 0.16 * math.sin(t * math.pi)
    return [math.cos(angle) * (radius + bend), 3.48 - 0.98 * t * t, math.sin(angle) * (radius + bend)]


def make_trunk():
    mesh = MeshData()
    segments = 10
    rings = 12
    base = srgb('#b98455')
    for ring in range(rings - 1):
        t0 = ring / (rings - 1)
        t1 = (ring + 1) / (rings - 1)
        y0, y1 = 3.48 * t0, 3.48 * t1
        # 自然粗细变化：整体向上收细，叠加轻微环状鼓包（不是等径直筒）
        bulge0 = 1 + .12 * math.sin(t0 * math.pi * 7 + .4)
        bulge1 = 1 + .12 * math.sin(t1 * math.pi * 7 + .4)
        r0, r1 = .24 * (1 - .72 * t0) * bulge0, .24 * (1 - .72 * t1) * bulge1
        cx0, cx1 = .16 * math.sin(t0 * math.pi), .16 * math.sin(t1 * math.pi)
        # 环纹明暗：深浅相间的棕色带（顶点色乘子，与白色材质相乘得到真实颜色）
        shade = .5 * ((.64 + .36 * math.cos(t0 * math.pi * 7)) + (.64 + .36 * math.cos(t1 * math.pi * 7)))
        mesh.set_color([base[0] * shade, base[1] * shade, base[2] * shade])
        for side in range(segments):
            a0 = 2 * math.pi * side / segments
            a1 = 2 * math.pi * (side + 1) / segments
            p00 = [cx0 + math.cos(a0) * r0, y0, math.sin(a0) * r0]
            p01 = [cx0 + math.cos(a1) * r0, y0, math.sin(a1) * r0]
            p11 = [cx1 + math.cos(a1) * r1, y1, math.sin(a1) * r1]
            p10 = [cx1 + math.cos(a0) * r1, y1, math.sin(a0) * r1]
            mesh.smooth_quad(p00, p01, p11, p10, [math.cos((a0 + a1) / 2), .1, math.sin((a0 + a1) / 2)])
    mesh.finalize_smooth()
    return mesh


def make_fronds(offset=0.0, length_scale=1.0):
    mesh = MeshData()
    for frond in range(12):
        angle = frond * (2 * math.pi / 12) + offset
        radial = [math.cos(angle), 0.0, math.sin(angle)]
        lateral = [-math.sin(angle), 0.0, math.cos(angle)]
        prev = point_on_frond(angle, 0)
        for step in range(1, 10):
            t = step / 9
            current = point_on_frond(angle, t)
            width = .035 * (1 - .55 * t)
            mesh.quad(
                [prev[0] - lateral[0] * width, prev[1], prev[2] - lateral[2] * width],
                [current[0] - lateral[0] * width, current[1], current[2] - lateral[2] * width],
                [current[0] + lateral[0] * width, current[1], current[2] + lateral[2] * width],
                [prev[0] + lateral[0] * width, prev[1], prev[2] + lateral[2] * width],
                radial,
            )
            prev = current

        for leaf in range(1, 10):
            t = leaf / 11
            base = point_on_frond(angle, t)
            next_base = point_on_frond(angle, min(t + .055, .96))
            reach = (.30 + .18 * t) * length_scale
            for side in (-1, 1):
                tip = [
                    base[0] + radial[0] * reach + lateral[0] * side * .22,
                    base[1] - .12 - .18 * t,
                    base[2] + radial[2] * reach + lateral[2] * side * .22,
                ]
                mesh.tri(
                    [base[0] + lateral[0] * side * .035, base[1], base[2] + lateral[2] * side * .035],
                    tip,
                    [next_base[0] + lateral[0] * side * .025, next_base[1] - .015, next_base[2] + lateral[2] * side * .025],
                    [0, 1, 0],
                )
    return mesh


def make_coconuts():
    mesh = MeshData()
    for index in range(3):
        angle = index * 2 * math.pi / 3 + .2
        center = [math.cos(angle) * .19, 3.28, math.sin(angle) * .19]
        segments, rings = 8, 5
        for ring in range(rings - 1):
            lat0 = -math.pi / 2 + math.pi * ring / (rings - 1)
            lat1 = -math.pi / 2 + math.pi * (ring + 1) / (rings - 1)
            for side in range(segments):
                a0, a1 = 2 * math.pi * side / segments, 2 * math.pi * (side + 1) / segments
                def sphere_point(lat, lon):
                    return [center[0] + .15 * math.cos(lat) * math.cos(lon), center[1] + .14 * math.sin(lat), center[2] + .15 * math.cos(lat) * math.sin(lon)]
                p00, p01 = sphere_point(lat0, a0), sphere_point(lat0, a1)
                p11, p10 = sphere_point(lat1, a1), sphere_point(lat1, a0)
                mesh.smooth_quad(p00, p01, p11, p10, [p00[0] - center[0], p00[1] - center[1], p00[2] - center[2]])
    mesh.finalize_smooth()
    return mesh


def make_crown_local(mesh):
    for index in range(1, len(mesh.positions), 3):
        mesh.positions[index] -= 3.48
    return mesh


def build_palm():
    OUT_FILE.parent.mkdir(parents=True, exist_ok=True)
    builder = Builder()
    palette = {
        'trunk': ('#ffffff', .92),
        'fronds': ('#238748', .88),
        'leaflets': ('#3ba94f', .84),
        'coconuts': ('#755039', .95),
    }
    materials = [{'name': name, 'pbrMetallicRoughness': {'baseColorFactor': srgb(color) + [1], 'metallicFactor': 0, 'roughnessFactor': roughness}} for name, (color, roughness) in palette.items()]
    material_index = {name: index for index, name in enumerate(palette)}
    meshes = [
        ('Trunk', make_trunk(), 'trunk'),
        ('Fronds', make_crown_local(make_fronds()), 'fronds'),
        ('Leaflets', make_crown_local(make_fronds(.11, .85)), 'leaflets'),
        ('Coconuts', make_crown_local(make_coconuts()), 'coconuts'),
    ]

    gltf_meshes = []
    gltf_nodes = [
        {'name': 'PalmTreeRoot', 'children': [1, 2]},
        {'name': 'Trunk', 'mesh': 0},
        {'name': 'Crown', 'translation': [0, 3.48, 0], 'children': [3, 4, 5]},
    ]
    # Crown geometry is local to its pivot so the canopy can sway independently.
    for mesh_index, (name, data, material) in enumerate(meshes):
        positions = builder.positions(data.positions)
        normals = builder.vec3(data.normals)
        attributes = {'POSITION': positions, 'NORMAL': normals}
        if data.has_color:
            attributes['COLOR_0'] = builder.colors(data.colors)
        gltf_meshes.append({'name': name, 'primitives': [{'attributes': attributes, 'material': material_index[material], 'mode': 4}]})
        if name != 'Trunk':
            gltf_nodes.append({'name': name, 'mesh': mesh_index})

    gltf = {
        'asset': {'version': '2.0', 'generator': 'PirateSurprisingFish-Palm'},
        'scene': 0,
        'scenes': [{'nodes': [0]}],
        'nodes': gltf_nodes,
        'meshes': gltf_meshes,
        'materials': materials,
        'buffers': [{'byteLength': len(builder.blob)}],
        'bufferViews': builder.views,
        'accessors': builder.accessors,
    }
    raw = json.dumps(gltf, separators=(',', ':')).encode('utf-8')
    raw += b' ' * ((4 - len(raw) % 4) % 4)
    binary = bytes(builder.blob) + b'\x00' * ((4 - len(builder.blob) % 4) % 4)
    glb = bytearray(struct.pack('<4sII', b'glTF', 2, 12 + 8 + len(raw) + 8 + len(binary)))
    glb.extend(struct.pack('<I4s', len(raw), b'JSON'))
    glb.extend(raw)
    glb.extend(struct.pack('<I4s', len(binary), b'BIN\x00'))
    glb.extend(binary)
    OUT_FILE.write_bytes(glb)
    return len(glb), sum(builder.accessors[index]['count'] for index in range(len(builder.accessors)) if builder.accessors[index]['type'] == 'VEC3' and index % 2 == 0)


if __name__ == '__main__':
    size, vertices = build_palm()
    print(f'palm-tree {size} bytes, {vertices} position values -> {OUT_FILE}')
