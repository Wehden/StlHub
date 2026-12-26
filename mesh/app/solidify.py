"""Explicit, preview-only cavity filling for sculptures, never automatic repair."""
import numpy as np
import trimesh
from scipy import ndimage
from .condition import _mend, count_components


class RebuildRefusal(ValueError):
    """Fixed descriptions of known limits, safe to display in a preview."""


# Bound the estimated number of leaf faces in each trimesh subdivision call.
_SUBDIVISION_BATCH_COST = 500_000


def _triangle_batches(triangles, pitch):
    """Split oversized faces lazily; never expand the whole surface at once."""
    for start in range(0, len(triangles), 256):
        pending = [triangles[start:start + 256]]
        while pending:
            batch = pending.pop()
            longest = np.linalg.norm(batch - np.roll(batch, 1, axis=1), axis=2).max(axis=1)
            levels = np.maximum(0, np.ceil(np.log2(np.maximum(longest / (pitch / 2), 1)))).astype(int)
            cost = sum(4 ** int(level) for level in levels)
            if cost <= _SUBDIVISION_BATCH_COST:
                yield batch
            elif len(batch) > 1:
                middle = len(batch) // 2
                pending.extend((batch[middle:], batch[:middle]))
            else:
                # Four coplanar children preserve winding and surface geometry.
                # Only a depth-first frontier is retained, including for a
                # single triangle larger than an entire subdivision batch.
                a, b, c = batch[0]
                ab, bc, ca = (a + b) / 2, (b + c) / 2, (c + a) / 2
                children = np.array([[a, ab, ca], [ab, b, bc], [ca, bc, c], [ab, bc, ca]])
                pending.extend(children[i:i + 1] for i in range(3, -1, -1))


def make_solid(source):
    if not source.is_watertight or not source.is_winding_consistent:
        raise RebuildRefusal("Preview Fix holes first. Filling needs a closed, consistently oriented surface")
    pitch = max(0.1, float(max(source.extents)) / 480)
    shape = np.ceil(source.extents / pitch).astype(np.int64) + 12
    if pitch > 0.2 or int(np.prod(shape)) > 64_000_000:
        raise RebuildRefusal("This model is too large to rebuild at the current detail level")
    # Subdivision of the full mesh can exceed the service's 4 GiB limit even
    # when the final grid is small. Rasterize bounded face groups instead.
    origin = np.floor(source.bounds[0] / pitch).astype(np.int64) - 4
    upper = np.ceil(source.bounds[1] / pitch).astype(np.int64) + 4
    grid = np.zeros(upper - origin + 1, dtype=bool)
    for triangles in _triangle_batches(source.triangles, pitch):
        vertices = triangles.reshape(-1, 3)
        faces = np.arange(len(vertices)).reshape(-1, 3)
        part = trimesh.Trimesh(vertices=vertices, faces=faces, process=False)
        voxels = part.voxelized(pitch=pitch)
        indices = np.rint(voxels.points / pitch).astype(np.int64) - origin
        grid[tuple(indices.T)] = True
    # Close only local gaps, then fill regions disconnected from the outside.
    # This intentionally removes cavities and can bridge narrow openings.
    closed = ndimage.binary_closing(grid, iterations=2)
    filled = ndimage.binary_fill_holes(closed)
    result = trimesh.voxel.ops.matrix_to_marching_cubes(filled, pitch=1)
    transform = trimesh.transformations.scale_and_translate(scale=pitch, translate=origin * pitch)
    result.apply_transform(transform)
    if len(result.faces) > 1_000_000:
        raise RebuildRefusal("The rebuilt model would exceed one million triangles")
    trimesh.smoothing.filter_taubin(result, iterations=10)
    details = [f"Filled cavities on a {pitch:.3f} mm grid after closing gaps over two grid steps; smoothed the reconstructed surface."]
    if not result.is_watertight or not result.is_winding_consistent:
        candidate, detail = _mend(result)
        if candidate is None:
            raise RebuildRefusal("The rebuilt model still has gaps")
        result = candidate
        result.merge_vertices(merge_tex=True, merge_norm=True)
        details.append(f"Repaired remeshing defects: {detail}")
    if (not result.is_watertight or not result.is_winding_consistent
            or count_components(result) != 1 or result.volume <= 0
            or len(result.faces) > 1_000_000):
        raise RebuildRefusal("Rebuilding couldn’t make one closed solid")
    return result, details
