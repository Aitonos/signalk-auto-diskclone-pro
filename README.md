# Auto Diskclone Pro

A full, bootable copy of the computer that runs Signal K, made on a schedule to a USB disk. If the system disk or SD card fails at sea, swap in the backup disk and it starts just as before.

Each backup disk gets a short code, like 01-2026, to write on it, so you can tell your disks apart at a glance. Between copies the backup disks rest, and wake by themselves when needed.

Use one backup disk, or up to three that take turns: each copy goes to the connected disk whose copy is the oldest. A disk that is not connected is simply left for later. Each disk can have a name, for example the one on a label stuck on it.

**Best practice:** two external disks that take turns, so a copy that goes wrong never leaves you without a good one. For full peace of mind, a third one, even an old one, kept away from the computer, at home or elsewhere on the boat, in case of flooding or an electrical fault. Every few weeks, bring it back and plug it in: the next copy goes to it by itself and brings it up to date.

## What the page shows

- **Now:** the disk this computer runs from, the last clone and the next one, with the disk each went or goes to. If the computer runs from a backup copy, for example after swapping in the backup disk when the system disk failed, it says so, with when and from which disk the copy was made. While a clone runs, each step, how long it has taken and what it is copying.
- **Backup disks:** each disk with the name you give it, its model, serial number and size, whether it is connected (or when it was last connected) and its last good copy. Disks can be renamed, and other connected disks can be made backup disks from here. Disks connected before are listed too, with when they were last connected and, if they were backup disks, their last copy.
- **Disk health:** the disks' own health readings (SMART), read once a day: whether a disk reports problems, and for NVMe disks how worn they are. Many USB enclosures don't pass these readings on; the page then says so.
- **Space:** how much this computer uses, and the space used and free on each backup disk after its last clone.
- **Schedule:** the days and the time, or off.
- **Options:** folders not to copy, typed or chosen from a list of folders sorted by size (folders the copy needs to start cannot be left out), whether to also stop Docker apps such as Home Assistant for the last minutes, and whether to wait while the autopilot is steering.
- **Telegram messages:** a message after each backup (how long it took, how big the copy is, the space left on the disk) and a report on the 1st of each month of every backup disk and how recent its copy is.
- **Every disk this computer has copied to:** a permanent record. A disk stays on it after it is removed from the backup disks, so you can always tell which disk may still hold an older copy. It can't be edited from the page, and the file only takes new lines (`chattr +a`).
- **History** of the last clones, and the **log** of the last one.

A Signal K warning (`notifications.diskClone`) goes out when a clone fails, or when the newest good clone is older than you set (14 days by default), and another one (`notifications.diskHealth`) when a disk reports health problems. Each goes out once, not over and over.

An optional PIN, in the plugin settings, is asked for before anything is started, stopped or changed from the page.

## Telegram

Choose one of these on the page:

- **Same Telegram bot as Alert Center:** if you use the Alert Center plugin, Auto Diskclone Pro sends its messages with the same bot and chat. Alert Center already passes Signal K warnings on, so a failed backup reaches you once, through Alert Center, not twice.
- **Its own Telegram bot:** the page walks you through it. Create the bot with @BotFather, paste its token (checked with Telegram), open your bot and press Start (your chat is found by itself and gets a message), and send a test message. A group or a chat id typed by hand is under Advanced.

The messages are sent by the helper, not by Signal K. That way you still hear about it if Signal K does not start again after a backup.

## How a copy works

1. It checks that a backup disk is connected and that the autopilot is not steering.
2. It copies everything while Signal K keeps working.
3. It stops Signal K for a couple of minutes, and your Docker apps if you chose so, and copies what changed in the meantime. That way nothing is copied halfway through being written.
4. It starts everything again and checks the copy: fsck on its file system, and its start-up files (`cmdline.txt`, `fstab`) must point at the backup disk itself, or the copy could not start on its own. A copy that fails these checks is reported as failed.

The clone is made by [rpi-clone](https://github.com/geerlingguy/rpi-clone), which uses rsync. The first copy to a disk is complete and slow, an hour or more. After that only what changed since the last copy is copied, usually in a few minutes. rsync checks each file as it copies it. The copy runs as a systemd service, not inside Signal K, so it carries on while Signal K is stopped. Anything it stopped is started again at the end, if the clone is stopped, and at the next boot after a power cut.

## Setup

1. Install **Auto Diskclone Pro** from the Signal K App Store and restart Signal K.
2. Install rpi-clone if you don't have it yet:
   ```sh
   curl -fsSL https://raw.githubusercontent.com/geerlingguy/rpi-clone/master/install | sudo bash
   ```
3. Run the setup once, as the user Signal K runs as. The page shows the exact command, usually:
   ```sh
   sudo bash ~/.signalk/node_modules/signalk-auto-diskclone-pro/helper/install.sh
   ```
   It installs a helper in `/usr/local/sbin`, five systemd units (the copy, its schedule, the start-up check and the monthly report with its timer) and one sudo rule that lets Signal K run that helper and nothing else. After updating the plugin, run it again when the page asks for it.
4. Connect a USB disk at least as big as what the computer uses. Open **Auto Diskclone Pro** and choose **Use as backup disk**. You type the disk's name to confirm, because everything on it is erased. The first clone is a full copy and can take an hour or more.

Settings live in `/etc/auto-diskclone/config.json`, and history and logs in `/var/lib/auto-diskclone/`. `helper/uninstall.sh` removes the helper, the units and the sudo rule; the backup disks are not touched.

## Requirements

- A Raspberry Pi (or another Linux computer) that boots from an SD card, NVMe or USB disk, with Signal K installed as a systemd service (`signalk.service`), as OpenPlotter and the Signal K installer set it up.
- python3, rpi-clone, and a logged-in Signal K administrator to use the page.
- Optional: smartmontools (`sudo apt install smartmontools`) for the disk health readings.

## Test a backup disk

Now and then, shut down, swap the backup disk in for the system disk (or boot from USB) and check it starts. A clone you have never booted is only a hope.

## License

AGPL-3.0-or-later. See LICENSE and NOTICE.
