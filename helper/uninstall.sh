#!/bin/bash
# Removes what install.sh set up. The backup disks and their clones are not touched.
set -u
if [ "$(id -u)" -ne 0 ]; then echo "Run this with sudo." >&2; exit 1; fi
systemctl disable --now auto-diskclone.timer auto-diskclone-report.timer auto-diskclone-recover.service 2>/dev/null
systemctl stop auto-diskclone.service 2>/dev/null
rm -f /etc/systemd/system/auto-diskclone.service /etc/systemd/system/auto-diskclone.timer \
      /etc/systemd/system/auto-diskclone-recover.service /etc/sudoers.d/auto-diskclone \
      /etc/systemd/system/auto-diskclone-report.service /etc/systemd/system/auto-diskclone-report.timer \
      /usr/local/sbin/auto-diskclone-helper
rm -rf /etc/systemd/system/auto-diskclone.timer.d
systemctl daemon-reload
echo "Removed. Settings stay in /etc/auto-diskclone and history in /var/lib/auto-diskclone."
echo "The record of disks (ledger.jsonl) is append only; to delete it: sudo chattr -a /var/lib/auto-diskclone/ledger.jsonl"
