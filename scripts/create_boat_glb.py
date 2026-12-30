# -*- coding: utf-8 -*-
"""Generate a stylized light-brown low-poly motorboat GLB (bow +Z)."""
import json, math, struct
from pathlib import Path

OUT = Path(__file__).resolve().parents[1] / 'public' / 'models' / 'boat'
OUT.mkdir(parents=True, exist_ok=True)
OUT_FILE = OUT / 'motorboat.glb'


def srgb(hex_color):
    value = hex_color.lstrip('#')
    out = []
    for i in (0, 2, 4):
        c = int(value[i:i + 2], 16) / 255.0
        out.append(c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4)
    return out


def sub(a, b): return [a[i] - b[i] for i in range(3)]
def cross(a, b): return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
def add(a, b): return [a[i] + b[i] for i in range(3)]
def mul(a, s): return [x * s for x in a]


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

    def colors(self, values):
        data = struct.pack('<' + 'f' * len(values), *values)
        view = self._view(data, 34962)
        self.accessors.append({'bufferView': view, 'componentType': 5126, 'count': len(values) // 3, 'type': 'VEC3'})
        return len(self.accessors) - 1


class MeshData:
    def __init__(self):
        self.positions = []
        self.normals = []
        self.colors = []
        self.current_color = None
        self.has_color = False
        self.smooth_faces = []

    def set_color(self, color):
        self.current_color = list(color)
        self.has_color = True

    def tri(self, p0, p1, p2, hint=None, normal=None):
        if normal is None:
            n = normalize(cross(sub(p1, p0), sub(p2, p0)))
            if hint is not None and sum(n[i] * hint[i] for i in range(3)) < 0:
                p1, p2 = p2, p1
                n = normalize(cross(sub(p1, p0), sub(p2, p0)))
        else:
            n = normal
        for p in (p0, p1, p2):
            self.positions.extend(p)
            self.normals.extend(n)
            if self.has_color:
                self.colors.extend(self.current_color or [1.0, 1.0, 1.0])

    def quad(self, p0, p1, p2, p3, hint=None):
        self.tri(p0, p1, p2, hint)
        self.tri(p0, p2, p3, hint)

    def smooth_tri(self, p0, p1, p2, hint=None):
        n = normalize(cross(sub(p1, p0), sub(p2, p0)))
        if hint is not None and sum(n[i] * hint[i] for i in range(3)) < 0:
            p1, p2 = p2, p1
        self.smooth_faces.append((p0, p1, p2, self.current_color if self.has_color else None))

    def smooth_quad(self, p0, p1, p2, p3, hint=None):
        self.smooth_tri(p0, p1, p2, hint)
        self.smooth_tri(p0, p2, p3, hint)

    def finalize_smooth(self):
        acc = {}
        for p0, p1, p2, _color in self.smooth_faces:
            n = normalize(cross(sub(p1, p0), sub(p2, p0)))
            for p in (p0, p1, p2):
                key = tuple(round(v, 5) for v in p)
                if key not in acc:
                    acc[key] = [0.0, 0.0, 0.0]
                acc[key] = add(acc[key], n)
        for p0, p1, p2, color in self.smooth_faces:
            for p in (p0, p1, p2):
                key = tuple(round(v, 5) for v in p)
                self.positions.extend(p)
                self.normals.extend(normalize(acc[key]))
                if self.has_color:
                    self.colors.extend(color or [1.0, 1.0, 1.0])

    def box(self, center, size):
        cx, cy, cz = center
        hx, hy, hz = size[0] / 2, size[1] / 2, size[2] / 2
        x0, x1 = cx - hx, cx + hx
        y0, y1 = cy - hy, cy + hy
        z0, z1 = cz - hz, cz + hz
        c = center
        faces = [
            ([(x1, y0, z0), (x1, y1, z0), (x1, y1, z1), (x1, y0, z1)], [1, 0, 0]),
            ([(x0, y0, z1), (x0, y1, z1), (x0, y1, z0), (x0, y0, z0)], [-1, 0, 0]),
            ([(x0, y1, z0), (x0, y1, z1), (x1, y1, z1), (x1, y1, z0)], [0, 1, 0]),
            ([(x0, y0, z1), (x0, y0, z0), (x1, y0, z0), (x1, y0, z1)], [0, -1, 0]),
            ([(x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1)], [0, 0, 1]),
            ([(x1, y0, z0), (x0, y0, z0), (x0, y1, z0), (x1, y1, z0)], [0, 0, -1]),
        ]
        for pts, hint in faces:
            self.quad(pts[0], pts[1], pts[2], pts[3], hint)


def build_boat():
    b = Builder()
    palette = {
        'hull': ('#d6a36c', 0.82),
        'hullAccent': ('#f1d7a7', 0.76),
        'deck': ('#f3dfb5', 0.86),
        'planks': ('#c58d57', 0.94),
        'trim': ('#9a6e49', 0.9),
        'cabin': ('#f9eac4', 0.82),
        'roof': ('#b37f55', 0.86),
        'glass': ('#235e6c', 0.22),
        'bench': ('#e0b67c', 0.88),
        'motor': ('#6d7573', 0.65),
        'propeller': ('#b6c2bd', 0.42),
    }
    materials = [{'name': k, 'pbrMetallicRoughness': {'baseColorFactor': srgb(v[0]) + [1], 'metallicFactor': 0.0, 'roughnessFactor': v[1]}} for k, v in palette.items()]
    mat_index = {k: i for i, k in enumerate(palette)}
    meshes = {}

    # Hull shell (U cross-section lofted along Z, bow at +Z)
    hull = MeshData()
    stations = [
        (-2.50, 0.52, -0.10, 0.34),
        (-2.10, 0.82, -0.22, 0.40),
        (-1.20, 0.96, -0.30, 0.44),
        (0.00, 1.00, -0.32, 0.46),
        (1.10, 0.92, -0.28, 0.44),
        (2.00, 0.62, -0.18, 0.40),
        (2.65, 0.10, -0.04, 0.34),
    ]
    section_fracs = [(-1.0, 1.0), (-0.98, 0.78), (-0.86, 0.34), (-0.52, 0.06), (0.0, 0.0), (0.52, 0.06), (0.86, 0.34), (0.98, 0.78), (1.0, 1.0)]
    sections = []
    for z, w, bottom, top in stations:
        h = top - bottom
        pts = []
        for fx, fy in section_fracs:
            pts.append([fx * w, bottom + fy * h, z])
        sections.append(pts)
    for i in range(len(stations) - 1):
        z_mid = (stations[i][0] + stations[i + 1][0]) / 2
        y_ctr = (stations[i][2] + stations[i][3]) / 2
        for j in range(len(section_fracs) - 1):
            p00, p10 = sections[i][j], sections[i + 1][j]
            p11, p01 = sections[i + 1][j + 1], sections[i][j + 1]
            cx = (p00[0] + p01[0]) / 2
            cy = (p00[1] + p01[1]) / 2
            hull.smooth_quad(p00, p10, p11, p01, [cx, cy - y_ctr, 0.0])
    hull.finalize_smooth()
    meshes['Hull'] = (hull, 'hull')

    # A narrow light band follows the upper hull and remains visible from above.
    accent = MeshData()
    for i in range(len(stations) - 1):
        z0, w0, bottom0, top0 = stations[i]
        z1, w1, bottom1, top1 = stations[i + 1]
        h0, h1 = top0 - bottom0, top1 - bottom1
        for side in (-1, 1):
            accent.quad(
                [side * w0 * .84, bottom0 + h0 * .53, z0],
                [side * w1 * .84, bottom1 + h1 * .53, z1],
                [side * w1 * .94, bottom1 + h1 * .70, z1],
                [side * w0 * .94, bottom0 + h0 * .70, z0],
                [side, .2, 0],
            )
    meshes['HullAccent'] = (accent, 'hullAccent')

    # Deck top surface + gunwale trim
    deck = MeshData()
    trim = MeshData()
    for i in range(len(stations) - 1):
        z0, w0, _, t0 = stations[i]
        z1, w1, _, t1 = stations[i + 1]
        deck.quad([-w0 * .95, t0 - .025, z0], [w0 * .95, t0 - .025, z0], [w1 * .95, t1 - .025, z1], [-w1 * .95, t1 - .025, z1], [0, 1, 0])
        for side in (-1, 1):
            trim.quad([side * w0 * 1.02, t0 + .025, z0], [side * w0 * .84, t0 + .025, z0], [side * w1 * .84, t1 + .025, z1], [side * w1 * 1.02, t1 + .025, z1], [0, 1, 0])
    meshes['Deck'] = (deck, 'deck')
    meshes['Gunwale'] = (trim, 'trim')

    planks = MeshData()
    for z, width in [(-2.15, .58), (-1.88, .72), (1.04, .82), (1.31, .72), (1.58, .60), (1.85, .46), (2.12, .30)]:
        planks.box((0, .405, z), (width * 2, .055, .075))
    meshes['DeckPlanks'] = (planks, 'planks')

    bow_rail = MeshData()
    for side in (-1, 1):
        bow_rail.box((side * .61, .58, 1.84), (.075, .10, 1.18))
    bow_rail.box((0, .58, 2.38), (1.22, .10, .075))
    meshes['BowRail'] = (bow_rail, 'trim')

    # Benches
    bench = MeshData()
    bench.box((0, 0.54, -1.72), (1.36, 0.11, 0.38))
    bench.box((0, 0.52, 1.48), (1.12, 0.11, 0.34))
    meshes['Benches'] = (bench, 'bench')

    # Cabin + roof + glazing
    cabin = MeshData()
    cabin.box((0, 0.80, -0.08), (1.18, 0.72, 1.56))
    meshes['Cabin'] = (cabin, 'cabin')
    roof = MeshData()
    roof.box((0, 1.19, -0.08), (1.44, 0.12, 1.84))
    meshes['Roof'] = (roof, 'roof')
    glass = MeshData()
    glass.box((0, 1.256, -0.08), (0.84, 0.035, 1.10))
    glass.box((0, 0.96, 0.715), (0.96, 0.32, 0.035))
    glass.box((-0.598, 0.96, -0.08), (0.03, 0.32, 1.02))
    glass.box((0.598, 0.96, -0.08), (0.03, 0.32, 1.02))
    meshes['Windows'] = (glass, 'glass')

    skylight = MeshData()
    skylight.box((0, 1.28, -0.08), (.66, .035, .78))
    for side in (-1, 1):
        skylight.box((side * .42, 1.28, -0.08), (.06, .05, .95))
    meshes['RoofSkylight'] = (skylight, 'glass')

    # Outboard motor
    motor = MeshData()
    motor.box((0, 0.25, -2.64), (0.34, 0.58, 0.34))
    motor.box((0, 0.60, -2.58), (0.44, 0.18, 0.46))
    meshes['Motor'] = (motor, 'motor')

    propeller = MeshData()
    propeller.box((0, .15, -2.93), (.12, .12, .38))
    propeller.box((.17, .15, -2.93), (.36, .065, .09))
    propeller.box((-.17, .15, -2.93), (.36, .065, .09))
    meshes['Propeller'] = (propeller, 'propeller')

    gltf_meshes = []
    nodes = [{'name': 'MotorboatRoot', 'children': []}]
    mesh_cache = {}
    for name, (md, mat) in meshes.items():
        pos = b.positions(md.positions)
        nrm = b.vec3(md.normals)
        mesh_index = len(gltf_meshes)
        gltf_meshes.append({'name': name, 'primitives': [{'attributes': {'POSITION': pos, 'NORMAL': nrm}, 'material': mat_index[mat], 'mode': 4}]})
        nodes.append({'name': name, 'mesh': mesh_index})
        nodes[0]['children'].append(len(nodes) - 1)

    gltf = {
        'asset': {'version': '2.0', 'generator': 'PirateSurprisingFish-Boat'},
        'scene': 0,
        'scenes': [{'nodes': [0]}],
        'nodes': nodes,
        'meshes': gltf_meshes,
        'materials': materials,
        'buffers': [{'byteLength': len(b.blob)}],
        'bufferViews': b.views,
        'accessors': b.accessors,
    }
    raw = json.dumps(gltf, separators=(',', ':')).encode('utf-8')
    raw += b' ' * ((4 - len(raw) % 4) % 4)
    blob = bytes(b.blob) + b'\x00' * ((4 - len(b.blob) % 4) % 4)
    glb = bytearray(struct.pack('<4sII', b'glTF', 2, 12 + 8 + len(raw) + 8 + len(blob)))
    glb.extend(struct.pack('<I4s', len(raw), b'JSON')); glb.extend(raw)
    glb.extend(struct.pack('<I4s', len(blob), b'BIN\x00')); glb.extend(blob)
    return glb


if __name__ == '__main__':
    data = build_boat()
    OUT_FILE.write_bytes(data)
    print('motorboat', len(data), 'bytes ->', OUT_FILE)
