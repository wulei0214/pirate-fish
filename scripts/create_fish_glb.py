# -*- coding: utf-8 -*-
"""Generate six low-poly animated GLB fish with real 3D bodies, fins and swim clips."""
import json, math, struct
from pathlib import Path

OUT = Path(__file__).resolve().parents[1] / 'public' / 'models' / 'fish'
OUT.mkdir(parents=True, exist_ok=True)

SPECIES = [
    ('reef-blue', '#2088c9', '#7fd4f2', 1.00, 0.92),
    ('sun-yellow', '#f2ad2f', '#ffe38a', 0.88, 1.00),
    ('coral-pink', '#ec587b', '#ffb3c4', 0.78, 1.12),
    ('deep-indigo', '#283780', '#677adb', 1.16, 0.82),
    ('mint-stripe', '#28b78f', '#c7f4d6', 0.84, 1.18),
    ('ember-orange', '#ef5d2c', '#ffbe72', 1.08, 0.95),
]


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


def cross(a, b):
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]


def normalize(v):
    l = math.sqrt(sum(x * x for x in v)) or 1.0
    return [x / l for x in v]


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

    def scalar(self, values):
        data = struct.pack('<' + 'f' * len(values), *values)
        view = self._view(data)
        self.accessors.append({'bufferView': view, 'componentType': 5126, 'count': len(values), 'type': 'SCALAR', 'min': [min(values)], 'max': [max(values)]})
        return len(self.accessors) - 1

    def quat(self, values):
        data = struct.pack('<' + 'f' * len(values), *values)
        view = self._view(data)
        self.accessors.append({'bufferView': view, 'componentType': 5126, 'count': len(values) // 4, 'type': 'VEC4'})
        return len(self.accessors) - 1


class MeshData:
    def __init__(self):
        self.positions = []
        self.normals = []
        self.colors = []

    def tri(self, p0, p1, p2, c0, c1, c2, hint=None):
        n = normalize(cross(sub(p1, p0), sub(p2, p0)))
        if hint is not None and sum(n[i] * hint[i] for i in range(3)) < 0:
            p1, p2, c1, c2 = p2, p1, c2, c1
            n = normalize(cross(sub(p1, p0), sub(p2, p0)))
        for p, c in ((p0, c0), (p1, c1), (p2, c2)):
            self.positions.extend(p)
            self.normals.extend(n)
            self.colors.extend(c)

    def quad(self, p00, p10, p11, p01, c00, c10, c11, c01, hint=None):
        self.tri(p00, p10, p11, c00, c10, c11, hint)
        self.tri(p00, p11, p01, c00, c11, c01, hint)


def build_fish(name, base_hex, accent_hex, length, tail_amp):
    base = srgb(base_hex)
    accent = srgb(accent_hex)
    cream = srgb('#f1f0d2')
    dark = [v * 0.62 for v in base]
    L = length

    b = Builder()
    meshes = []
    mesh_index = {}

    # ---------- Body ----------
    body = MeshData()
    zs = [-0.62, -0.50, -0.34, -0.18, 0.00, 0.18, 0.36, 0.52, 0.64, 0.72]
    radii = [(0.055, 0.085), (0.13, 0.20), (0.24, 0.34), (0.32, 0.42), (0.35, 0.44), (0.33, 0.41), (0.28, 0.35), (0.21, 0.27), (0.12, 0.17), (0.015, 0.025)]
    seg = 8
    rings = []
    ring_colors = []
    stripe_rings = {2, 5} if name in ('mint-stripe', 'reef-blue', 'deep-indigo') else {3}
    for i, ((rz, (rx, ry))) in enumerate(zip(zs, radii)):
        ring, colors = [], []
        for j in range(seg):
            a = j / seg * math.tau
            ring.append([math.cos(a) * rx * L, math.sin(a) * ry * L, rz * L])
            top = max(0.0, math.sin(a))
            belly = max(0.0, -math.sin(a))
            c = mix(base, dark, top * 0.24)
            c = mix(c, accent, (top ** 2) * 0.38)
            c = mix(c, cream, belly ** 2 * 0.72)
            if i in stripe_rings:
                c = mix(c, accent, 0.55)
            colors.append(c)
        rings.append(ring)
        ring_colors.append(colors)
    for i in range(len(rings) - 1):
        for j in range(seg):
            k = (j + 1) % seg
            mid = (j + 0.5) / seg * math.tau
            hint = [math.cos(mid), math.sin(mid), 0.0]
            body.quad(rings[i][j], rings[i + 1][j], rings[i + 1][k], rings[i][k], ring_colors[i][j], ring_colors[i + 1][j], ring_colors[i + 1][k], ring_colors[i][k], hint)
    # Dorsal fin (vertical, swept back)
    droot = [0, 0.36 * L, 0.05 * L]
    dtop = [0, 0.68 * L, -0.16 * L]
    dback = [0, 0.40 * L, -0.46 * L]
    body.tri(droot, dtop, dback, accent, accent, mix(accent, dark, 0.35), [1, 0, 0])
    d2root = [0, -0.34 * L, -0.04 * L]
    d2front = [0, -0.42 * L, -0.34 * L]
    d2back = [0, -0.62 * L, -0.44 * L]
    body.tri(d2root, d2front, d2back, accent, accent, mix(accent, dark, 0.3), [1, 0, 0])
    # Eyes (small dark faceted beads on both sides)
    for side in (-1, 1):
        ex = side * 0.285 * L
        ez = 0.50 * L
        ey = 0.10 * L
        body.tri([ex, ey + .045 * L, ez], [ex, ey, ez + .045 * L], [ex, ey, ez - .045 * L], dark, dark, dark, [side, 0, 0])
        body.tri([ex, ey - .045 * L, ez], [ex, ey, ez - .045 * L], [ex, ey, ez + .045 * L], dark, dark, dark, [side, 0, 0])
    # Pectoral fins are folded into the body mesh to keep animated draw calls low.
    for side in (-1, 1):
        root = [side * 0.28 * L, -0.04 * L, 0.12 * L]
        tip = [side * 0.86 * L, -0.09 * L, -0.18 * L]
        mid = [side * 0.58 * L, 0.01 * L, 0.22 * L]
        body.tri(root, tip, mid, accent, mix(accent, base, 0.35), accent, [0, 1, 0])
    mesh_index['body'] = len(meshes)
    meshes.append((name + 'Body', body))

    # ---------- Tail ----------
    tail = MeshData()
    r = [0, 0, 0]
    up_tip = [0, 0.56 * L, -0.80 * L]
    up_mid = [0, 0.17 * L, -0.38 * L]
    low_mid = [0, -0.17 * L, -0.38 * L]
    low_tip = [0, -0.56 * L, -0.80 * L]
    tc = mix(accent, base, 0.35)
    td = mix(accent, dark, 0.28)
    tail.tri(r, up_tip, up_mid, tc, td, tc, [1, 0, 0])
    tail.tri(r, up_mid, low_mid, tc, tc, tc, [1, 0, 0])
    tail.tri(r, low_mid, low_tip, tc, tc, td, [1, 0, 0])
    mesh_index['tail'] = len(meshes)
    meshes.append((name + 'Tail', tail))

    # glTF meshes/materials
    materials = [{
        'name': 'fishVertexColor',
        'doubleSided': True,
        'pbrMetallicRoughness': {'baseColorFactor': [1, 1, 1, 1], 'metallicFactor': 0.0, 'roughnessFactor': 0.5}
    }]
    gltf_meshes = []
    for mname, md in meshes:
        pos = b.positions(md.positions)
        nrm = b.vec3(md.normals)
        col = b.vec3(md.colors)
        gltf_meshes.append({'name': mname, 'primitives': [{'attributes': {'POSITION': pos, 'NORMAL': nrm, 'COLOR_0': col}, 'material': 0, 'mode': 4}]})

    # Nodes: root, body, tail
    tail_pivot = [0, 0, -0.52 * L]
    nodes = [
        {'name': name + 'Root', 'children': [1, 2]},
        {'name': name + 'Body', 'mesh': mesh_index['body']},
        {'name': name + 'Tail', 'mesh': mesh_index['tail'], 'translation': tail_pivot},
    ]

    # Animation: tail sway
    times = [i / 8.0 for i in range(9)]
    time_acc = b.scalar(times)

    def quat_axis(axis, angle):
        s = math.sin(angle / 2.0)
        if axis == 'y':
            return [0.0, s, 0.0, math.cos(angle / 2.0)]
        if axis == 'z':
            return [0.0, 0.0, s, math.cos(angle / 2.0)]
        return [s, 0.0, 0.0, math.cos(angle / 2.0)]

    tail_vals = []
    for t in times:
        w = math.tau * 2.0 * t
        tail_vals.extend(quat_axis('y', math.sin(w) * 0.38 * tail_amp))
    tail_out = b.quat(tail_vals)
    gltf = {
        'asset': {'version': '2.0', 'generator': 'PirateSurprisingFish-v2'},
        'scene': 0,
        'scenes': [{'nodes': [0]}],
        'nodes': nodes,
        'meshes': gltf_meshes,
        'materials': materials,
        'buffers': [{'byteLength': len(b.blob)}],
        'bufferViews': b.views,
        'accessors': b.accessors,
        'animations': [{
            'name': 'swim',
            'samplers': [
                {'input': time_acc, 'output': tail_out, 'interpolation': 'LINEAR'},
            ],
            'channels': [
                {'sampler': 0, 'target': {'node': 2, 'path': 'rotation'}},
            ],
        }],
    }
    raw = json.dumps(gltf, separators=(',', ':')).encode('utf-8')
    raw += b' ' * ((4 - len(raw) % 4) % 4)
    blob = bytes(b.blob) + b'\x00' * ((4 - len(b.blob) % 4) % 4)
    glb = bytearray(struct.pack('<4sII', b'glTF', 2, 12 + 8 + len(raw) + 8 + len(blob)))
    glb.extend(struct.pack('<I4s', len(raw), b'JSON')); glb.extend(raw)
    glb.extend(struct.pack('<I4s', len(blob), b'BIN\x00')); glb.extend(blob)
    return glb


for name, base_hex, accent_hex, length, tail_amp in SPECIES:
    data = build_fish(name, base_hex, accent_hex, length, tail_amp)
    (OUT / (name + '.glb')).write_bytes(data)
    print(name, len(data), 'bytes')
