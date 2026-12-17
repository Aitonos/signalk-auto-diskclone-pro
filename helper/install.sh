#!/bin/bash
# One-time setup of signalk-disk-clone on the computer that runs Signal K.
# Run it with sudo from the plugin folder:
#   sudo bash ~/.signalk/node_modules/signalk-disk-clone/helper/install.sh
# It installs the helper, three systemd units and one sudo rule that lets the
# Signal K user run the helper, and nothing else, as root.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
if [ "$(id -u)" -ne 0 ]; then echo "Run this with sudo." >&2; exit 1; fi
user="${SUDO_USER:-}"
if [ -z "$user" ] || [ "$user" = root ]; then
  echo "Run it with sudo as the user Signal K runs as (for example pi), not as root." >&2; exit 1
fi
home="$(getent passwd "$user" | cut -d: -f6)"

command -v python3 >/dev/null || { echo "python3 is missing." >&2; exit 1; }
if ! command -v rpi-clone >/dev/null && [ ! -x /usr/local/sbin/rpi-clone ]; then
  echo "rpi-clone is missing. Install it first:" >&2
  echo "  curl -fsSL https://raw.githubusercontent.com/geerlingguy/rpi-clone/master/install | sudo bash" >&2
  exit 1
fi

install -m 0755 -o root -g root "$here/signalk-disk-clone-helper" /usr/local/sbin/signalk-disk-clone-helper
for unit in signalk-disk-clone.service signalk-disk-clone.timer signalk-disk-clone-recover.service \
            signalk-disk-clone-report.service signalk-disk-clone-report.timer; do
  install -m 0644 -o root -g root "$here/$unit" "/etc/systemd/system/$unit"
done
install -d -m 0755 /etc/signalk-disk-clone /var/lib/signalk-disk-clone

if [ ! -f /etc/signalk-disk-clone/config.json ]; then
  cat > /etc/signalk-disk-clone/config.json <<JSON
{
  "disks": [],
  "excludes": ["$home/.cache", "$home/.signalk/.cache/kopia"],
  "stopDocker": true,
  "checkAutopilot": true,
  "signalkPort": 3000,
  "schedule": { "enabled": true, "days": ["Sun"], "time": "04:30" },
  "signalkConfigDir": "$home/.signalk"
}
JSON
  chmod 0644 /etc/signalk-disk-clone/config.json
fi

# Older setups: remember where Signal K keeps its settings (to find Alert Center).
python3 - "$home/.signalk" <<'PY'
import json, sys
p = '/etc/signalk-disk-clone/config.json'
c = json.load(open(p))
if not c.get('signalkConfigDir'):
    c['signalkConfigDir'] = sys.argv[1]
    json.dump(c, open(p, 'w'), indent=2)
PY

rule="/etc/sudoers.d/signalk-disk-clone"
echo "$user ALL=(root) NOPASSWD: /usr/local/sbin/signalk-disk-clone-helper" > "$rule.new"
chmod 0440 "$rule.new"
visudo -cf "$rule.new" >/dev/null
mv "$rule.new" "$rule"

systemctl daemon-reload
systemctl enable signalk-disk-clone-recover.service >/dev/null
systemctl enable --now signalk-disk-clone-report.timer >/dev/null
# Fills in the record of disks and the Telegram status for the page.
/usr/local/sbin/signalk-disk-clone-helper recover >/dev/null
# Writes the schedule from the configuration and turns the timer on or off.
/usr/local/sbin/signalk-disk-clone-helper set "$(python3 -c 'import json; print(json.dumps({"schedule": json.load(open("/etc/signalk-disk-clone/config.json"))["schedule"]}))')"
command -v smartctl >/dev/null || [ -x /usr/sbin/smartctl ] || \
  echo "Optional: sudo apt install smartmontools, to see the health (SMART) of the disks."
echo "signalk-disk-clone is set up. Open AutoDisk Clone Pro in Signal K to add a backup disk."
