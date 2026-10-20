#!/usr/bin/env python3
"""Render both runner/init image pins from a tested published digest."""
import argparse
from pathlib import Path
import re


def render(manifest, image):
    if not re.fullmatch(r'laminarflow:30500/stlhub/actions-runner@sha256:[0-9a-f]{64}', image):
        raise ValueError('Expected immutable StlHub runner registry digest')
    rendered, count = re.subn(r'(?m)^(\s*image: )laminarflow:30500/stlhub/actions-runner@sha256:[0-9a-f]{64}\s*$',
                              lambda match: match[1] + image, manifest)
    if count != 2:
        raise ValueError('Expected exactly two runner/init image fields')
    return rendered


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--image', required=True)
    parser.add_argument('--manifest', type=Path, default=Path('k8s/runner/ci-runners.yaml'))
    args = parser.parse_args()
    print(render(args.manifest.read_text(), args.image), end='')
