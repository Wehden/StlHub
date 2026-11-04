"""Audit the installed image inventory, including its package installer."""
import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile


def audit(inventory: Path, report: Path) -> int:
    packages = json.loads(inventory.read_text())
    if not isinstance(packages, list) or not packages:
        raise ValueError('Image package inventory must be a nonempty list')
    requirements = []
    for package in packages:
        if not isinstance(package, dict):
            raise ValueError('Invalid package record')
        name, version = package.get('name'), package.get('version')
        if not isinstance(name, str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]*', name):
            raise ValueError('Invalid package name')
        if not isinstance(version, str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9.!+_-]*', version):
            raise ValueError('Invalid package version')
        requirements.append(f'{name}=={version}')
    with tempfile.TemporaryDirectory(prefix='stlhub-image-audit-') as directory:
        pinned = Path(directory) / 'installed.txt'
        pinned.write_text('\n'.join(sorted(requirements)) + '\n')
        # No dependency resolution or package installation: audit exactly what
        # the built image ships, including pip and transitive dependencies.
        return subprocess.run([sys.executable, '-m', 'pip_audit', '--strict', '--no-deps',
                               '--disable-pip', '-r', str(pinned), '-f', 'json',
                               '-o', str(report.resolve())], check=False).returncode


if __name__ == '__main__':
    raise SystemExit(audit(Path(sys.argv[1]), Path(sys.argv[2])))
