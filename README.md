# Disk Clone

A full, bootable copy of the computer that runs Signal K, made on a schedule to a USB disk. If the system disk or SD card fails at sea, swap in the backup disk and it starts just as before.

Use one backup disk, or up to three that take turns: each copy goes to the connected disk whose copy is the oldest. A disk that is not connected is simply left for later. Each disk can have a name, for example the one on a label stuck on it.

**Best practice:** two external disks that take turns, so a copy that goes wrong never leaves you without a good one. For full peace of mind, a third one, even an old one, kept away from the computer, at home or elsewhere on the boat, in case of flooding or an electrical fault. Every few weeks, bring it back and plug it in: the next copy goes to it by itself and brings it up to date.

## What the page shows

- **Now:** the last clone and the next one. While a clone runs, each step, how long it has taken and what it is copying.
- **Backup disks:** each disk with its name, whether it is connected and its last good copy. Disks can be renamed, and other connected disks can be made backup disks from here.
- **Space:** how much this computer uses, and the space used and free on each backup disk after its last clone.
- **Schedule:** the days and the time, or off.
- **Options:** folders not to copy (caches that rebuild themselves), whether to also stop Docker apps such as Home Assistant for the last minutes, and whether to wait while the autopilot is steering.
- **History** of the last clones, and the **log** of the last one.

A Signal K warning (`notifications.diskClone`) goes out when a clone fails, or when the newest good clone is older than you set (14 days by default). It goes out once, not over and over. To get it on your phone, use a plugin that forwards notifications.

## How a copy works

1. It checks that a backup disk is connected and that the autopilot is not steering.
2. It copies everything while Signal K keeps working.
3. It stops Signal K for a couple of minutes, and your Docker apps if you chose so, and copies what changed in the meantime. That way nothing is copied halfway through being written.
4. It starts everything again and checks the copy.

The clone is made by [rpi-clone](https://github.com/geerlingguy/rpi-clone). It copies only what changed since the last clone, so after the first one a clone is quick. The copy runs as a systemd service, not inside Signal K, so it carries on while Signal K is stopped. Anything it stopped is started again at the end, if the clone is stopped, and at the next boot after a power cut.

## Setup

1. Install **Disk Clone** from the Signal K App Store and restart Signal K.
2. Install rpi-clone if you don't have it yet:
   ```sh
   curl -fsSL https://raw.githubusercontent.com/geerlingguy/rpi-clone/master/install | sudo bash
   ```
3. Run the setup once, as the user Signal K runs as. The page shows the exact command, usually:
   ```sh
   sudo bash ~/.signalk/node_modules/signalk-disk-clone/helper/install.sh
   ```
   It installs a helper in `/usr/local/sbin`, three systemd units and one sudo rule that lets Signal K run that helper and nothing else.
4. Connect a USB disk at least as big as what the computer uses. Open **Disk Clone** and choose **Use as backup disk**. You type the disk's name to confirm, because everything on it is erased. The first clone is a full copy and can take an hour or more.

Settings live in `/etc/signalk-disk-clone/config.json`, and history and logs in `/var/lib/signalk-disk-clone/`. `helper/uninstall.sh` removes the helper, the units and the sudo rule; the backup disks are not touched.

## Requirements

- A Raspberry Pi (or another Linux computer) that boots from an SD card, NVMe or USB disk, with Signal K installed as a systemd service (`signalk.service`), as OpenPlotter and the Signal K installer set it up.
- python3, rpi-clone, and a logged-in Signal K administrator to use the page.

## Test a backup disk

Now and then, shut down, swap the backup disk in for the system disk (or boot from USB) and check it starts. A clone you have never booted is only a hope.

## License

AGPL-3.0-or-later. See LICENSE and NOTICE.
