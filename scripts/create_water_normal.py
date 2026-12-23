# -*- coding: utf-8 -*-
"""Generate seamless water normal maps for three.js Water2."""
import numpy as np
from PIL import Image
from pathlib import Path

OUT = Path(__file__).resolve().parents[1] / 'public' / 'textures'
OUT.mkdir(parents=True, exist_ok=True)

N = 512
u, v = np.meshgrid(np.linspace(0, 1, N, endpoint=False), np.linspace(0, 1, N, endpoint=False))

MAPS = [
    [  # map 0: broad swell + fine cross ripples
        (0.42, 5, 3, 0.2), (0.28, -7, 6, 1.4), (0.18, 13, 4, 2.2),
        (0.14, 11, -9, 0.7), (0.09, 19, 7, 1.9), (0.06, -17, 15, 2.8),
    ],
    [  # map 1: second flow direction, complementary phase
        (0.38, 4, -5, 2.0), (0.26, 8, 5, 0.4), (0.17, -11, 9, 1.1),
        (0.15, 15, 8, 2.6), (0.08, -21, 5, 0.9), (0.07, 17, -16, 3.1),
    ],
]


def make_map(components):
    h = np.zeros((N, N), dtype=np.float64)
    dhdu = np.zeros_like(h)
    dhdv = np.zeros_like(h)
    for amp, kx, ky, phase in components:
        angle = 2 * np.pi * (kx * u + ky * v) + phase
        h += amp * np.sin(angle)
        dhdu += amp * np.cos(angle) * 2 * np.pi * kx
        dhdv += amp * np.cos(angle) * 2 * np.pi * ky
    strength = 0.075
    nx = -dhdu * strength
    ny = -dhdv * strength
    nz = np.ones_like(h)
    length = np.sqrt(nx * nx + ny * ny + nz * nz)
    nx, ny, nz = nx / length, ny / length, nz / length
    # three.js Water2 reconstructs: (r*2-1, b, g*2-1)
    r = np.clip(nx * 0.5 + 0.5, 0, 1)
    g = np.clip(nz * 0.5 + 0.5, 0, 1)
    b = np.clip(0.5 + ny * 0.25, 0, 1)
    rgb = np.stack([r, g, b], axis=-1)
    return Image.fromarray((rgb * 255).astype(np.uint8), 'RGB')


if __name__ == '__main__':
    for i, comps in enumerate(MAPS):
        path = OUT / f'water_normal_{i}.png'
        make_map(comps).save(path)
        print(path.name, path.stat().st_size)
