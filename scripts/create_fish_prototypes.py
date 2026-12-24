# -*- coding: utf-8 -*-
"""R1b 鱼原型（仅出图阶段）：银白流线型 + 彩色圆润型。

纯 Python 生成 GLB（无第三方依赖），无动画 clip（R1b 接入时改用顶点着色器摆尾）。
输出到本文件所在目录：prototype-silver-streamline.glb、prototype-colorful-round.glb
"""
import json
import math
import struct
from pathlib import Path

OUT = Path(__file__).resolve().parents[1] / 'public' / 'models' / 'fish'
TAU = math.tau


def srgb(hex_color):
    value = hex_color.lstrip('#')
    out = []
    for i in (0, 2, 4):
        c = int(value[i:i + 2], 16) / 255.0
        out.append(c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4)
    return out


def mix(a, b, t):
    return [a[i] * (1 - t) + b[i] * t for i in range(3)]


def sub(a, b):
    return [a[i] - b[i] for i in range(3)]


def add(a, b):
    return [a[i] + b[i] for i in range(3)]


def scale(a, s):
    return [a[i] * s for i in range(3)]


def dot(a, b):
    return sum(a[i] * b[i] for i in range(3))


def cross(a, b):
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]


def normalize(v):
    length = math.sqrt(sum(x * x for x in v)) or 1.0
    return [x / length for x in v]


class Builder:
    def __init__(self):
        self.blob = bytearray()
        self.views = []
        self.accessors = []

    def _view(self, data, target=None):
        while len(self.blob) % 4:
            self.blob.append(0)
        offset = len(self.blob)
        self.blob.extend(data)
        view = {'buffer': 0, 'byteOffset': offset, 'byteLength': len(data)}
        if target:
            view['target'] = target
        self.views.append(view)
        return len(self.views) - 1

    def positions(self, values):
        data = struct.pack('<' + 'f' * len(values), *values)
        view = self._view(data, 34962)
        mins = [min(values[i::3]) for i in range(3)]
        maxs = [max(values[i::3]) for i in range(3)]
        self.accessors.append({'bufferView': view, 'componentType': 5126, 'count': len(values) // 3, 'type': 'VEC3', 'min': mins, 'max': maxs})
        return len(self.accessors) - 1

    def vec3(self, values):
        data = struct.pack('<' + 'f' * len(values), *values)
        view = self._view(data, 34962)
        self.accessors.append({'bufferView': view, 'componentType': 5126, 'count': len(values) // 3, 'type': 'VEC3'})
        return len(self.accessors) - 1


class MeshData:
    """非索引三角形列表：每个角点自带位置 / 法线 / 顶点色。"""

    def __init__(self):
        self.positions = []
        self.normals = []
        self.colors = []
        self.triangle_count = 0

    def vertex(self, p, n, c):
        self.positions.extend(p)
        self.normals.extend(n)
        self.colors.extend(c)

    def tri(self, p0, p1, p2, c0, c1, c2, hint=None, normals=None):
        if normals is None:
            n = normalize(cross(sub(p1, p0), sub(p2, p0)))
            if hint is not None and dot(n, hint) < 0:
                p1, p2 = p2, p1
                c1, c2 = c2, c1
                n = normalize(cross(sub(p1, p0), sub(p2, p0)))
            n0 = n1 = n2 = n
        else:
            n0, n1, n2 = normals
        for p, c, nn in ((p0, c0, n0), (p1, c1, n1), (p2, c2, n2)):
            self.vertex(p, nn, c)
        self.triangle_count += 1

    def quad(self, p00, p10, p11, p01, c00, c10, c11, c01, hint=None, normals=None):
        if normals is None:
            self.tri(p00, p10, p11, c00, c10, c11, hint)
            self.tri(p00, p11, p01, c00, c11, c01, hint)
        else:
            n00, n10, n11, n01 = normals
            self.tri(p00, p10, p11, c00, c10, c11, normals=(n00, n10, n11))
            self.tri(p00, p11, p01, c00, c11, c01, normals=(n00, n11, n01))


def body_point(rings, i, j, seg, L):
    z, rx, ry = rings[i]
    a = j / seg * TAU
    return [math.cos(a) * rx * L, math.sin(a) * ry * L, z * L]


def body_normal(rings, i, j, seg, L):
    """按相邻环/相邻角度做中心差分，得到平滑的椭球体法线（朝外）。"""
    count = len(rings)
    jm, jp = (j - 1) % seg, (j + 1) % seg
    du = sub(body_point(rings, i, jp, seg, L), body_point(rings, i, jm, seg, L))
    i0, i1 = max(0, i - 1), min(count - 1, i + 1)
    dv = sub(body_point(rings, i1, j, seg, L), body_point(rings, i0, j, seg, L))
    n = normalize(cross(du, dv))
    a = j / seg * TAU
    outward = [math.cos(a), math.sin(a), 0.0]
    if dot(n, outward) < 0:
        n = [-x for x in n]
    return n


def build_body(md, rings, seg, L, color_fn):
    count = len(rings)
    pts = [[body_point(rings, i, j, seg, L) for j in range(seg)] for i in range(count)]
    nrm = [[body_normal(rings, i, j, seg, L) for j in range(seg)] for i in range(count)]
    cols = [[color_fn(j / seg * TAU, rings[i][0] * L) for j in range(seg)] for i in range(count)]
    for i in range(count - 1):
        for j in range(seg):
            k = (j + 1) % seg
            md.quad(
                pts[i][j], pts[i + 1][j], pts[i + 1][k], pts[i][k],
                cols[i][j], cols[i + 1][j], cols[i + 1][k], cols[i][k],
                normals=(nrm[i][j], nrm[i + 1][j], nrm[i + 1][k], nrm[i][k]),
            )
    # 头尾封口（半径已收得很小，三角形扇即可）
    nose_c = ring_center_color(cols[-1])
    tail_c = ring_center_color(cols[0])
    nose = [0.0, 0.0, rings[-1][0] * L]
    tail = [0.0, 0.0, rings[0][0] * L]
    for j in range(seg):
        k = (j + 1) % seg
        md.tri(nose, pts[-1][j], pts[-1][k], nose_c, cols[-1][j], cols[-1][k], hint=[0, 0, 1], normals=(normalize([0, 0, 1]), nrm[-1][j], nrm[-1][k]))
        md.tri(tail, pts[0][k], pts[0][j], tail_c, cols[0][k], cols[0][j], hint=[0, 0, -1], normals=(normalize([0, 0, -1]), nrm[0][k], nrm[0][j]))


def ring_center_color(colors):
    total = [0.0, 0.0, 0.0]
    for c in colors:
        for i in range(3):
            total[i] += c[i]
    return scale(total, 1 / len(colors))


def write_glb(path, mesh_name, md):
    b = Builder()
    pos = b.positions(md.positions)
    nrm = b.vec3(md.normals)
    col = b.vec3(md.colors)
    gltf = {
        'asset': {'version': '2.0', 'generator': 'ShoreShockingFish-R1b-prototype'},
        'scene': 0,
        'scenes': [{'nodes': [0]}],
        'nodes': [{'name': mesh_name, 'mesh': 0}],
        'meshes': [{'name': mesh_name, 'primitives': [{'attributes': {'POSITION': pos, 'NORMAL': nrm, 'COLOR_0': col}, 'material': 0, 'mode': 4}]}],
        'materials': [{'name': 'fishVertexColor', 'doubleSided': True, 'pbrMetallicRoughness': {'baseColorFactor': [1, 1, 1, 1], 'metallicFactor': 0.08, 'roughnessFactor': 0.42}}],
        'buffers': [{'byteLength': len(b.blob)}],
        'bufferViews': b.views,
        'accessors': b.accessors,
    }
    raw = json.dumps(gltf, separators=(',', ':')).encode('utf-8')
    raw += b' ' * ((4 - len(raw) % 4) % 4)
    blob = bytes(b.blob) + b'\x00' * ((4 - len(b.blob) % 4) % 4)
    glb = bytearray(struct.pack('<4sII', b'glTF', 2, 12 + 8 + len(raw) + 8 + len(blob)))
    glb.extend(struct.pack('<I4s', len(raw), b'JSON'))
    glb.extend(raw)
    glb.extend(struct.pack('<I4s', len(blob), b'BIN\x00'))
    glb.extend(blob)
    path.write_bytes(glb)
    return {'file': path.name, 'bytes': len(glb), 'triangles': md.triangle_count, 'vertices': len(md.positions) // 3}


# ---------------------------------------------------------------------------
# 原型 A：银白流线型（细长、叉尾、低背鳍，银白渐变）
# ---------------------------------------------------------------------------
def build_silver():
    L = 1.0
    seg = 12
    rings = [
        (-0.62, 0.020, 0.040), (-0.52, 0.065, 0.115), (-0.38, 0.105, 0.180), (-0.24, 0.140, 0.235),
        (-0.10, 0.165, 0.270), (0.04, 0.175, 0.285), (0.18, 0.170, 0.280), (0.32, 0.155, 0.255),
        (0.44, 0.130, 0.215), (0.54, 0.100, 0.170), (0.62, 0.065, 0.115), (0.68, 0.015, 0.030),
    ]
    base = srgb('#eef5fa')
    back = srgb('#b7ccd9')
    belly = srgb('#ffffff')
    fin = srgb('#e0ecf3')
    dark = srgb('#1d2a33')

    def body_color(a, z):
        top = max(0.0, math.sin(a))
        low = max(0.0, -math.sin(a))
        c = mix(base, back, top ** 1.6 * 0.62)
        c = mix(c, belly, low ** 1.5 * 0.85)
        if abs(math.sin(a)) < 0.2:  # 侧线
            c = mix(c, srgb('#aabfcd'), 0.35)
        return c

    md = MeshData()
    build_body(md, rings, seg, L, body_color)

    # 背鳍（低矮、后掠）
    md.tri([0, 0.27, 0.24], [0, 0.24, -0.06], [0, 0.50, -0.20], fin, fin, mix(fin, dark, 0.15), hint=[1, 0, 0])
    # 叉尾
    tail_c = mix(fin, base, 0.25)
    root = [0, 0, -0.62]
    up_tip, up_mid = [0, 0.42, -0.98], [0, 0.14, -0.80]
    low_mid, low_tip = [0, -0.14, -0.80], [0, -0.42, -0.98]
    md.tri(root, up_tip, up_mid, tail_c, mix(fin, dark, 0.2), tail_c, hint=[1, 0, 0])
    md.tri(root, up_mid, low_mid, tail_c, tail_c, tail_c, hint=[1, 0, 0])
    md.tri(root, low_mid, low_tip, tail_c, tail_c, mix(fin, dark, 0.2), hint=[1, 0, 0])
    # 胸鳍
    for side in (-1, 1):
        md.tri([side * 0.16, -0.03, 0.18], [side * 0.44, -0.10, -0.06], [side * 0.30, -0.01, 0.10], fin, mix(fin, base, 0.4), fin, hint=[0, 1, 0])
    # 眼睛
    ez, ey = 0.47, 0.07
    ex = 0.122
    for side in (-1, 1):
        x = side * ex
        md.tri([x, ey + 0.035, ez], [x, ey, ez + 0.035], [x, ey, ez - 0.035], dark, dark, dark, hint=[side, 0, 0])
        md.tri([x, ey - 0.035, ez], [x, ey, ez - 0.035], [x, ey, ez + 0.035], dark, dark, dark, hint=[side, 0, 0])
        # 眼高光
        hx = side * (ex + 0.004)
        md.tri([hx, ey + 0.014, ez + 0.010], [hx, ey + 0.006, ez + 0.022], [hx, ey + 0.002, ez + 0.010], srgb('#f4f8fa'), srgb('#f4f8fa'), srgb('#f4f8fa'), hint=[side, 0, 0])
    return md


# ---------------------------------------------------------------------------
# 原型 B：彩色圆润型（短圆、大尾扇、圆背鳍，暖橙色 + 奶油腹 + 浅色竖纹）
# ---------------------------------------------------------------------------
def build_colorful():
    L = 1.0
    seg = 12
    rings = [
        (-0.52, 0.030, 0.055), (-0.42, 0.100, 0.170), (-0.30, 0.190, 0.290), (-0.17, 0.270, 0.390),
        (-0.04, 0.320, 0.455), (0.09, 0.335, 0.470), (0.21, 0.310, 0.435), (0.32, 0.260, 0.365),
        (0.41, 0.190, 0.265), (0.48, 0.070, 0.100),
    ]
    # 顶点色做中性灰白的明暗细节，色相由材质的 setColorAt / material.color 逐条上色
    base = srgb('#f5f5f5')
    back = srgb('#c4c4c4')
    belly = srgb('#ffffff')
    fin = srgb('#ececec')
    stripe = srgb('#ffffff')
    dark = srgb('#1d2a33')

    def body_color(a, z):
        top = max(0.0, math.sin(a))
        low = max(0.0, -math.sin(a))
        c = mix(base, back, top ** 1.5 * 0.55)
        c = mix(c, belly, low ** 1.4 * 0.8)
        # 竖向浅色条纹（沿 z）
        if abs(math.sin((z + 0.1) * 11.0)) > 0.86:
            c = mix(c, stripe, 0.35)
        return c

    md = MeshData()
    build_body(md, rings, seg, L, body_color)

    # 圆背鳍
    md.tri([0, 0.42, 0.16], [0, 0.40, -0.18], [0, 0.66, -0.06], fin, fin, mix(fin, dark, 0.12), hint=[1, 0, 0])
    md.tri([0, 0.40, -0.18], [0, 0.36, -0.30], [0, 0.60, -0.26], fin, mix(fin, dark, 0.1), mix(fin, dark, 0.2), hint=[1, 0, 0])
    # 大尾扇
    tail_c = mix(fin, base, 0.35)
    root = [0, 0, -0.52]
    up_tip, up_mid = [0, 0.40, -0.90], [0, 0.14, -0.80]
    low_mid, low_tip = [0, -0.14, -0.80], [0, -0.40, -0.90]
    md.tri(root, up_tip, up_mid, tail_c, mix(fin, dark, 0.15), tail_c, hint=[1, 0, 0])
    md.tri(root, up_mid, low_mid, tail_c, tail_c, tail_c, hint=[1, 0, 0])
    md.tri(root, low_mid, low_tip, tail_c, tail_c, mix(fin, dark, 0.15), hint=[1, 0, 0])
    # 胸鳍
    for side in (-1, 1):
        md.tri([side * 0.30, -0.05, 0.10], [side * 0.56, -0.12, -0.20], [side * 0.48, 0.02, -0.02], fin, mix(fin, base, 0.4), fin, hint=[0, 1, 0])
    # 眼睛
    ez, ey = 0.37, 0.13
    ex = 0.225
    for side in (-1, 1):
        x = side * ex
        md.tri([x, ey + 0.055, ez], [x, ey, ez + 0.055], [x, ey, ez - 0.055], dark, dark, dark, hint=[side, 0, 0])
        md.tri([x, ey - 0.055, ez], [x, ey, ez - 0.055], [x, ey, ez + 0.055], dark, dark, dark, hint=[side, 0, 0])
        hx = side * (ex + 0.004)
        md.tri([hx, ey + 0.024, ez + 0.016], [hx, ey + 0.010, ez + 0.034], [hx, ey + 0.004, ez + 0.016], srgb('#f4f8fa'), srgb('#f4f8fa'), srgb('#f4f8fa'), hint=[side, 0, 0])
    return md


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    manifest = {}
    manifest['silver-streamline'] = write_glb(OUT / 'prototype-silver-streamline.glb', 'silver-streamline', build_silver())
    manifest['colorful-round'] = write_glb(OUT / 'prototype-colorful-round.glb', 'colorful-round', build_colorful())
    print(json.dumps(manifest, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
