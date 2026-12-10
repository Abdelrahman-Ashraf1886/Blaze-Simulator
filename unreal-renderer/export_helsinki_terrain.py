"""Sample the Helsinki source mesh for Blaze's fixed-step collision heightfield."""
import argparse
import json
import math
from pathlib import Path


def triangles(path):
    vertices = []
    for line in path.read_text(encoding="utf-8").splitlines():
        fields = line.split()
        if not fields:
            continue
        if fields[0] == "v":
            vertices.append(tuple(map(float, fields[1:4])))
        elif fields[0] == "f":
            face = [int(field.split("/")[0]) for field in fields[1:]]
            face = [vertices[index - 1 if index > 0 else index] for index in face]
            for index in range(1, len(face) - 1):
                yield face[0], face[index], face[index + 1]


def export(source, destination):
    meshes = sorted(source.glob("*_L17_*.obj"))
    if len(meshes) != 4:
        raise ValueError("Expected four Helsinki L17 OBJ tiles")
    west, south, size = 7000, 4250, 250
    rows = columns = size + 1
    levels = [[None] * columns for _ in range(rows)]
    for mesh in meshes:
        for (ax, ay, az), (bx, by, bz), (cx, cy, cz) in triangles(mesh):
            denominator = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy)
            if abs(denominator) < 1e-10:
                continue
            for y in range(max(south, math.ceil(min(ay, by, cy))), min(south + size, math.floor(max(ay, by, cy))) + 1):
                for x in range(max(west, math.ceil(min(ax, bx, cx))), min(west + size, math.floor(max(ax, bx, cx))) + 1):
                    u = ((by - cy) * (x - cx) + (cx - bx) * (y - cy)) / denominator
                    v = ((cy - ay) * (x - cx) + (ax - cx) * (y - cy)) / denominator
                    if min(u, v, 1 - u - v) >= -1e-8:
                        z = az * u + bz * v + cz * (1 - u - v)
                        row, col = y - south, x - west
                        if levels[row][col] is None or z > levels[row][col]:
                            levels[row][col] = z

    candidates = []
    for r in range(20, rows - 20):
        for c in range(20, columns - 20):
            height = levels[r][c]
            if height is None or height > 20:
                continue
            window = [levels[y][x] for y in range(r - 4, r + 5) for x in range(c - 4, c + 5)]
            if None in window or max(window) - min(window) > 0.5:
                continue
            candidates.append(((r - size / 2) ** 2 + (c - size / 2) ** 2, r, c, height))
    if not candidates:
        raise ValueError("No clear launch area was found")
    _, row, column, elevation = min(candidates)
    missing = sum(h is None for line in levels for h in line)
    if missing > rows * columns * 0.02:
        raise ValueError(f"Unexpected gaps in city topology: {missing} cells")
    # Fill seams and clipped edges from the closest populated cell on a neighboring row.
    for r, line in enumerate(levels):
        for c, height in enumerate(line):
            if height is not None:
                continue
            nearby = [(dy * dy + dx * dx, levels[r + dy][c + dx])
                      for dy in range(-3, 4) for dx in range(-3, 4)
                      if 0 <= r + dy < rows and 0 <= c + dx < columns and levels[r + dy][c + dx] is not None]
            if not nearby:
                raise ValueError(f"No geometry near cell {r}, {c}")
            line[c] = min(nearby)[1]
    grid = dict(rows=rows, columns=columns, cellSizeM=1,
                cornerM=[-column - .5, -row - .5],
                heightsM=[round(z - elevation, 3) for line in reversed(levels) for z in line],
                sourceOriginM=[west + column, south + row, elevation])
    destination.write_text(json.dumps(grid, separators=(",", ":")) + "\n", encoding="utf-8")
    print("Launch origin", grid["sourceOriginM"], "filled cells", missing)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("source", type=Path)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    export(args.source, args.destination)
