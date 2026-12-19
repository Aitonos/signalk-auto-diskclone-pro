# Auto Diskclone Pro

Your boat computer, cloned and ready to swap in. Auto Diskclone Pro makes a full, bootable copy of the computer that runs Signal K to a USB disk, on a schedule. If the system disk or SD card fails at sea, plug in the backup disk and the computer starts from it, with your charts, plugins, settings and Docker apps just as they were at the last copy.

![The page: the system disk, two backup disks taking turns, the last and next copy](docs/screenshots/1_now.jpg)

## What it does

- **Bootable copies on a schedule.** Choose the days and the time. The first copy to a disk takes an hour or so; after that only what changed is copied, usually in a few minutes.
- **Up to three backup disks that take turns.** Each copy goes to the connected disk whose copy is the oldest. A disk that is away is simply left for later. Best practice: two disks that take turns, and a third, even an old one, kept somewhere else.
- **Every copy is checked.** fsck on its file system, and its start-up files must point at the backup disk itself, or it could not start on its own. A copy that fails a check is reported as failed.
- **A master password for the copies' passwords.** A backup disk is easy to take away, and it holds everything. With a master password, each copy locks its passwords and keys in a vault on the disk. See below.
- **A code to label each disk.** Every backup disk gets a short code, like 01-2026, shown on a cream tag. Write it on the disk, so you can tell your disks apart the day you need one.
- **Disk health.** The disks' own readings (SMART) once a day, also for NVMe disks and through most USB cases for them, with a Signal K warning when a disk reports problems.
- **A speed test for every disk you connect,** with a verdict and a short guide to choosing a backup disk.
- **An alarm when a backup disk is unplugged,** in Signal K and on Telegram, so you know at once whether it was you.
- **Telegram messages** after each copy and a report on the 1st of each month, through Alert Center's bot or one of its own, set up step by step on the page.
- **A permanent record of every disk** this computer has copied to, which only takes new lines, so you always know which disk may still hold an old copy.
- **Backup disks rest between copies,** and wake by themselves when needed.
- **After each copy, its free space is wiped (TRIM)** when the disk allows it.
- **An optional PIN** for every action on the page.

## The page

Six sections that fold away, only **1. Now** open:

1. **Now:** the disk the computer runs from, with its health and space, the backup disks, and the last and next copy. When the computer runs from a backup copy, it says so, also after the disk has moved from its USB case into the computer. **Clone now** names the disk the copy goes to; if no backup disk is connected, it says why and lists what is connected. When a copy ends, the page shows how it went.
2. **Add a backup disk:** the other disks connected, each with its speed test, and the guide to choosing one.
3. **When and what to copy:** the schedule, options, and folders not to copy, chosen from a list sorted by size. What the copy needs to start can't be left out.
4. **Telegram messages.**
5. **Security:** the PIN, the master password, and the unplug alarm.
6. **History:** the last copies, the record of disks, and the log of the last copy.

Two Signal K warnings go out, each once and not over and over: `notifications.diskClone` when a copy fails or the newest good copy is older than you set (14 days by default), and `notifications.diskHealth` when a disk reports problems.

![Folders not to copy, biggest first](docs/screenshots/3_folders.jpg)

## The master password

A copy has to start on its own when you swap it in, with nobody there to type a password, so the disk as a whole can't be encrypted. The master password locks what matters most instead.

When it is set, each copy, after it is made:

- puts these files in a vault on the backup disk, encrypted, and takes them off the copy: the Tailscale identity, SSH keys, Home Assistant's logins and integrations, files named like a token or password in the Signal K folder (Kopia and rclone included), GitHub, npm and Claude tokens, the passwords saved in Firefox and Chromium, this plugin's Telegram bot, and any file you add;
- empties the passwords and tokens in Signal K's plugin settings, and the plugins stay on;
- gives the copy new SSH host keys and a new key for Signal K's logins.

The Wi-Fi stays in the copy, so a swapped-in copy is on the boat's network and its page can be reached. Signal K users can log in all along: their passwords are only stored scrambled. The browsers' open sessions (their cookies) stay in the copy: on that computer, log out of the sites that matter, or add their files to the vault.

The copy is locked with a public key, so copies run at night without the password. Opening the vault needs the master password, or the code on the recovery sheet you get when you set it. The sheet keeps working after you change the password. Keep it at home, never with the disks.

When the computer starts from a locked copy, Signal K raises a warning (`notifications.backupCopyLocked`) and the page asks for the master password. Type it, and in a minute or two everything is back and Signal K, Docker and Tailscale have restarted. Close and open the browser afterwards, so it finds its saved passwords again.

![A copy with its passwords locked, asking for the master password](docs/screenshots/5_locked_copy.jpg)

Copies made before the master password was set held the passwords in the clear. Where the disk allows TRIM, the next copy wipes them from its free space; where it doesn't, the page says so. To be sure, change those passwords once.

## How a copy works

1. It checks that a backup disk is connected and that the autopilot is not steering. If the desktop mounted the backup disk by itself when it was plugged in, it is unmounted first; a disk mounted any other way is left alone, and the copy waits for another day.
2. It copies everything while Signal K keeps working.
3. It stops Signal K for a couple of minutes, and your Docker apps if you choose so, and copies what changed in the meantime, so nothing is copied halfway through being written.
4. It starts everything again, checks the copy, locks its passwords if there is a master password, and wipes its free space where the disk allows it.

The copy is made by [rpi-clone](https://github.com/geerlingguy/rpi-clone), which uses rsync. It runs as a systemd service, not inside Signal K, so it carries on while Signal K is stopped. Whatever it stopped is started again at the end, if the copy is cancelled, and at the next boot after a power cut.

## Telegram

Choose one of these on the page:

- **Same bot as Alert Center:** if you use the Alert Center plugin, Auto Diskclone Pro sends its messages with the same bot and chat. Alert Center already passes Signal K warnings on, so a failed copy reaches you once, not twice.
- **Its own bot:** the page walks you through it: create the bot with @BotFather, paste its token (checked with Telegram), open your bot and press Start (your chat is found by itself), and send a test message.

The messages are sent by the helper, not by Signal K, so you still hear about it if Signal K does not start again after a copy.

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
   It installs a helper in `/usr/local/sbin`, five systemd units (the copy, its schedule, the start-up check, and the monthly report with its timer) and one sudo rule that lets Signal K run that helper and nothing else. After an update, run it again when the page asks for it.
4. Connect a USB disk at least as big as what the computer uses. Open **Auto Diskclone Pro** and choose **Use as backup disk**. You type the disk's name to confirm, because everything on it is erased.
5. Optional: set a master password under **5. Security**, and print the recovery sheet.

Settings live in `/etc/auto-diskclone/`, and history and logs in `/var/lib/auto-diskclone/`. `helper/uninstall.sh` removes the helper, the units and the sudo rule; the backup disks are not touched.

## Requirements

- A Raspberry Pi, or another Linux computer, that boots from an SD card, NVMe or USB disk, with Signal K running as a systemd service (`signalk.service`), as OpenPlotter and the Signal K installer set it up.
- python3, openssl, rpi-clone, and a Signal K administrator login to use the page.
- Optional: smartmontools (`sudo apt install smartmontools`) for the disk health readings.

## Try a backup disk

Now and then, shut down, take out or disconnect the system disk, and start from the backup disk. A Raspberry Pi whose boot order lists USB after the system disk starts from the backup disk by itself; `sudo rpi-eeprom-config` shows it (`BOOT_ORDER=0xf461` means SD card, then NVMe, then USB). If you use a master password, unlock the copy from its page while you are at it. A copy you have never started is only a hope.

Back on the system disk after the test, expect two things. Logins made while the copy ran, such as Home Assistant in a browser, are not known to the system disk: log in again. And services that renew their own login with a cloud, such as Tuya in Home Assistant, may ask to be signed in again, because the copy renewed it last.

## License

AGPL-3.0-or-later. See LICENSE and NOTICE.
