#!/bin/bash
# Removes what install.sh set up. The backup disks and their clones are not touched.
set -u
if [ "$(id -u)" -ne 0 ]; then echo "Run this with sudo." >&2; exit 1; fi
systemctl disable --now signalk-disk-clone.timer signalk-disk-clone-report.timer signalk-disk-clone-recover.service 2>/dev/null
systemctl stop signalk-disk-clone.service 2>/dev/null
rm -f /etc/systemd/system/signalk-disk-clone.service /etc/systemd/system/signalk-disk-clone.timer \
      /etc/systemd/system/signalk-disk-clone-recover.service /etc/sudoers.d/signalk-disk-clone \
      /etc/systemd/system/signalk-disk-clone-report.service /etc/systemd/system/signalk-disk-clone-report.timer \
      /usr/local/sbin/signalk-disk-clone-helper
rm -rf /etc/systemd/system/signalk-disk-clone.timer.d
systemctl daemon-reload
echo "Removed. Settings stay in /etc/signalk-disk-clone and history in /var/lib/signalk-disk-clone."
echo "The record of disks (ledger.jsonl) is append only; to delete it: sudo chattr -a /var/lib/signalk-disk-clone/ledger.jsonl"
