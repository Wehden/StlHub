"""Explicit, preview-only cavity filling for sculptures, never automatic repair."""
import numpy as np
import trimesh
from scipy import ndimage
from .condition import _mend, count_components


def make_solid(source):
    if not source.is_watertight or not source.is_winding_consistent:
        raise ValueError("Make solid needs a closed, consistently wound mesh; preview repair first")
    pitch = max(0.1, float(max(source.extents)) / 480)
    shape = np.ceil(source.extents / pitch).astype(np.int64) + 12
    if pitch > 0.2 or int(np.prod(shape)) > 64_000_000:
        raise ValueError("Make solid exceeds the fine-grid processing budget")
    # Subdivision of the full mesh can exceed the service's 4 GiB limit even
    # when the final grid is small. Rasterize bounded face groups instead.
    origin = np.floor(source.bounds[0] / pitch).astype(np.int64) - 4
    upper = np.ceil(source.bounds[1] / pitch).astype(np.int64) + 4
    grid = np.zeros(upper - origin + 1, dtype=bool)
    triangles = source.triangles
    longest = np.linalg.norm(triangles - np.roll(triangles, 1, axis=1), axis=2).max(axis=1)
    levels = np.maximum(0, np.ceil(np.log2(np.maximum(longest / (pitch / 2), 1)))).astype(int)
    if np.any(levels > 10):
        raise ValueError("Surface triangles exceed the fine-grid subdivision budget")
    costs = 4 ** levels
    start = 0
    while start < len(source.faces):
        end = start
        cost = 0
        while end < len(source.faces) and end - start < 256:
            if end > start and cost + costs[end] > 500_000:
                break
            cost += costs[end]
            end += 1
        part = trimesh.Trimesh(vertices=source.vertices, faces=source.faces[start:end], process=False)
        part.remove_unreferenced_vertices()
        voxels = part.voxelized(pitch=pitch)
        indices = np.rint(voxels.points / pitch).astype(np.int64) - origin
        grid[tuple(indices.T)] = True
        start = end
    # Close only local gaps, then fill regions disconnected from the outside.
    # This intentionally removes cavities and can bridge narrow openings.
    closed = ndimage.binary_closing(grid, iterations=2)
    filled = ndimage.binary_fill_holes(closed)
    result = trimesh.voxel.ops.matrix_to_marching_cubes(filled, pitch=1)
    transform = trimesh.transformations.scale_and_translate(scale=pitch, translate=origin * pitch)
    result.apply_transform(transform)
    if len(result.faces) > 1_000_000:
        raise ValueError("Make solid result exceeds one million faces")
    trimesh.smoothing.filter_taubin(result, iterations=10)
    details = [f"Filled cavities on a {pitch:.3f} mm grid after closing gaps over two grid steps; smoothed the reconstructed surface."]
    if not result.is_watertight or not result.is_winding_consistent:
        candidate, detail = _mend(result)
        if candidate is None:
            raise ValueError("Could not close the reconstructed solid")
        result = candidate
        result.merge_vertices(merge_tex=True, merge_norm=True)
        details.append(f"Repaired remeshing defects: {detail}")
    if (not result.is_watertight or not result.is_winding_consistent
            or count_components(result) != 1 or result.volume <= 0
            or len(result.faces) > 1_000_000):
        raise ValueError("Make solid did not produce one closed positive-volume component")
    return result, details
