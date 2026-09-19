#!/usr/bin/env bash
set -Eeuo pipefail

BACKUP_DIR=/home/stlhub-backups
EXPORT_FILE=/etc/exports.d/stlhub-backup.exports
EXPORT_LINE='/home/stlhub-backups 192.168.1.94(rw,sync,no_subtree_check,root_squash)'

[[ ${EUID} -eq 0 ]] || { echo "Run this script with sudo on standpunkt." >&2; exit 1; }

backup_root=$(mktemp -d /var/backups/stlhub-nfs.XXXXXXXX)
if [[ -f ${EXPORT_FILE} ]]; then
  cp -a "${EXPORT_FILE}" "${backup_root}/"
fi

python3 - <<'PY'
import os
from pathlib import Path

path = Path('/home/stlhub-backups')
path.mkdir(mode=0o750, parents=False, exist_ok=True)
os.chown(path, 10001, 10001)
os.chmod(path, 0o750)
PY

install -d -m 755 /etc/exports.d
printf '%s\n' "${EXPORT_LINE}" > "${EXPORT_FILE}"
systemctl enable --now nfs-server
exportfs -ra

echo "Backup: ${backup_root}"
echo "STL.Hub NFS destination ready: ${BACKUP_DIR} -> pragmatic (192.168.1.94)"
exportfs -v | sed -n '/\/home\/stlhub-backups/,+2p'
