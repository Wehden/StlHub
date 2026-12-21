"""Offline geometric controls for the fixed example slice."""
from pathlib import Path
import struct
import sys
import unittest

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from hints import hints


def square(radius):
    return [(-radius, -radius), (radius, -radius), (radius, radius), (-radius, radius)]


def walls(radius, height=1, taper=0):
    faces = []
    base, top = square(radius), square(radius + taper)
    for i in range(4):
        a, b = (*base[i-1], 0), (*base[i], 0)
        c, d = (*top[i], height), (*top[i-1], height)
        faces.extend([[a, b, c], [a, c, d]])
    return np.array(faces, dtype="<f4")


def path(layer, radius, role=1, sides=4):
    points = square(radius)
    return b"".join(struct.pack("<HBHHHH", layer, role,
                                *(round((128 + v)*200) for v in points[i-1] + points[i]))
                    for i in range(sides))


class HintTests(unittest.TestCase):
    def test_centred_taper_with_through_hole_and_offset_floor(self):
        # Both wall loops must be followed. An intended hole has no interior
        # paths. A 0.1 mm change in Z moves the outer contour by 1 mm.
        model = np.concatenate([walls(10, taper=10), walls(4)])
        model += np.array([41, -62, 57], dtype="<f4")
        before = model.copy()
        packed = b"".join(path(k, 10 + (k-.5)*2 - .225) + path(k, 4.225)
                          for k in range(1, 6))
        self.assertEqual(hints(model, packed), {"sampled": 5, "ambiguous": 0, "issues": []})
        np.testing.assert_array_equal(model, before)
        outside = b"".join(path(k, 10 + (k-.5)*2 - .225) for k in range(1, 6))
        issue = hints(model, outside)["issues"][0]
        self.assertEqual(max(abs(issue["x"]-128), abs(issue["y"]-128)), 4)

    def test_one_missing_side_and_one_missing_layer(self):
        packed = path(1, 10) + path(3, 10, sides=3) + path(4, 10, 2) + path(5, 10, 3)
        result = hints(walls(10), packed)
        self.assertEqual([item["layer"] for item in result["issues"]], [2, 3])
        # Fourth side traverses the top edge. Report bed-space coordinates.
        self.assertEqual(result["issues"][1]["y"], 138)

    def test_sample_whole_model_even_when_paths_are_sparse(self):
        result = hints(walls(10, height=24), path(120, 10))
        self.assertEqual(result["sampled"], 20)
        self.assertEqual(result["ambiguous"], 0)
        self.assertEqual(len(result["issues"]), 3)
        self.assertTrue(all(1 <= i["layer"] <= 120 for i in result["issues"]))

    def test_open_branches_and_over_budget_sections_are_incomplete(self):
        crossing = np.concatenate([walls(10), walls(10) + np.array([5, 5, 0], dtype="<f4")])
        cases = [crossing, walls(10)[:-2], np.tile(walls(10), (2, 1, 1)),
                 np.tile(walls(10), (4097, 1, 1))]
        for model in cases:
            self.assertEqual(hints(model, b""), {"sampled": 5, "ambiguous": 5, "issues": []})
        overloaded = path(1, 10)*5001
        result = hints(walls(10), overloaded)
        self.assertEqual(result["ambiguous"], 1)
        self.assertNotIn(1, [i["layer"] for i in result["issues"]])

    def test_coplanar_contacts_are_not_hints(self):
        model = walls(10)
        # An unrelated face on the exact sample height makes the cut ambiguous.
        model = np.concatenate([model, np.array([[[0,0,.5],[1,0,.5],[0,1,.5]]], dtype="<f4")])
        self.assertEqual(hints(model, b"")["ambiguous"], 1)

    def test_bad_inputs_are_not_clean_screens(self):
        for data in [b"bad", path(0, 1), path(1, 1, 0), struct.pack("<HBHHHH", 1, 1, 0, 0, 51201, 10)]:
            with self.assertRaises(ValueError):
                hints(walls(10), data)
        for geometry in [np.ones((3, 3), dtype="<f4"), walls(10).astype(float),
                         np.full((1, 3, 3), np.nan, dtype="<f4")]:
            with self.assertRaises(ValueError):
                hints(geometry, b"")


if __name__ == "__main__":
    unittest.main()
