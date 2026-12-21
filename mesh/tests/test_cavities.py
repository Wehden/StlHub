"""Exact enclosure is explicit. Keep open holes and the original exterior."""
from hashlib import sha256
from pathlib import Path
import sys

import numpy as np
import pytest
import trimesh

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import cavities
from app.operations import operate


def box(size, at=(0, 0, 0), *, exterior=False):
    mesh = trimesh.creation.box(extents=[size] * 3)
    if not exterior:
        mesh.invert()
    return mesh.apply_translation(at)


def source_at(tmp_path, *parts):
    source = tmp_path / "in.stl"
    trimesh.util.concatenate(parts).export(source)
    return source


def test_preserve_order_normals_and_through_bore(tmp_path):
    ring = trimesh.creation.annulus(r_min=5, r_max=13, height=12, sections=24)
    source = source_at(tmp_path, box(2, (9, 0, 1)), ring, box(3, (-9, 0, 0)))
    data = bytearray(source.read_bytes())
    data[84 + 12 * 50 + 48] = 123
    source.write_bytes(data)
    output = tmp_path / "out.stl"
    report = operate(source, output, "cavities")
    assert report["can_save"] and report["material_change"]
    assert (tmp_path / "baseline.stl").read_bytes() == source.read_bytes() == data
    assert output.read_bytes()[84:] == data[84 + 12 * 50:-12 * 50]
    fill = report["cavities"]
    assert fill["source_sha256"] == sha256(data).hexdigest()
    assert fill["result_sha256"] == sha256(output.read_bytes()).hexdigest()
    assert sorted(fill["voids_mm3"]) == [8, 27]
    assert sorted(fill["heights_mm"]) == [6, 7]
    assert fill["after_mm3"] == pytest.approx(ring.volume)
    assert fill["before_mm3"] == pytest.approx(ring.volume - 35)
    assert not trimesh.load_mesh(output).contains([[0, 0, 0]])[0]


@pytest.mark.parametrize("parts", [
    [box(3, (12, 0, 0))],  # disjoint
    [box(4, (9, 0, 0))],  # crosses
    [box(4, (8, 0, 0))],  # touches
    [box(4), box(2)],  # nested
    [box(4), box(2, (2, 0, 0))],  # overlapping
    [box(4), box(2, exterior=True)],  # material island
    [box(4, exterior=True)],  # reversed
    [box(4), box(4, (4, 4, 4))],  # shared point
])
def test_unsafe_void_layouts(tmp_path, parts):
    source = source_at(tmp_path, box(20, exterior=True), *parts)
    with pytest.raises(cavities.CavityRefusal):
        operate(source, tmp_path / "out.stl", "cavities")


def test_box_in_through_hole_is_outside(tmp_path):
    ring = trimesh.creation.annulus(r_min=5, r_max=13, height=12, sections=24)
    source = source_at(tmp_path, ring, box(2))
    with pytest.raises(cavities.CavityRefusal):
        operate(source, tmp_path / "out.stl", "cavities")


@pytest.mark.parametrize("limit", ["TIME_LIMIT", "MAX_PAIRS", "MAX_RAY_TESTS", "MAX_FACES", "MAX_GROUPS"])
def test_no_approximation_when_limits_hit(tmp_path, monkeypatch, limit):
    source = source_at(tmp_path, box(20, exterior=True), box(8))
    monkeypatch.setattr(cavities, limit, 0)
    with pytest.raises(cavities.CavityRefusal):
        operate(source, tmp_path / "out.stl", "cavities")


def test_refuse_unwelded_crack_and_ascii(tmp_path):
    source = source_at(tmp_path, box(20, (10, 0, 0), exterior=True), box(2, (10, 0, 0)))
    raw = bytearray(source.read_bytes())
    xyz = np.ndarray((24, 9), "<f4", raw, 96, (50, 4))
    xyz[tuple(np.argwhere(xyz == 0)[0])] = 1e-10
    source.write_bytes(raw)
    with pytest.raises(ValueError):
        operate(source, tmp_path / "out.stl", "cavities")
    source.write_text(trimesh.exchange.stl.export_stl_ascii(box(10, exterior=True)))
    with pytest.raises(cavities.CavityRefusal, match="binary"):
        operate(source, tmp_path / "out.stl", "cavities")


def test_incident_faces_may_only_share_their_common_edge_or_vertex():
    v = (0, 0, 0)
    x, y = (4, 0, 0), (0, 4, 0)
    for second, expected in [
        ((v, x, (2, 1, 0)), True), ((v, x, (2, -1, 0)), False),
        ((v, (1, 1, 1), (1, 1, -1)), True), ((v, (1, 1, 1), (-1, 1, 1)), False),
        (((0, 1, 0), (-1, 0, 0), (-1, 3, 0)), True),
    ]:
        assert cavities._overlap((v, x, y), second) == expected
        assert cavities._overlap(second, (x, v, y)) == expected
