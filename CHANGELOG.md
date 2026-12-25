# Changelog

## Unreleased

- Saving a new schedule no longer starts a copy at once. systemd started the timer's copy when the new schedule had a time between the last copy and now, which stopped Signal K for several minutes. A copy started by the timer now goes ahead only in the hour after one of the scheduled times. The helper is now version 9: run `helper/install.sh` again when the page asks.

## 1.0.0 — 2026-12-19 — A master password for the copies' passwords

- A master password. Each copy locks its passwords and keys in a vault on the backup disk: the Tailscale identity, SSH keys, Home Assistant's logins and integrations, token and password files in the Signal K folder, GitHub, npm and Claude tokens, and the plugin's own Telegram bot. Plugin settings keep their place with the secrets emptied, and the plugins stay on. The copy gets new SSH host keys and a new key for Signal K's logins. The Wi-Fi stays, so the copy's page can be reached.
- Locking needs only a public key, so copies still run at night with nobody there. Opening needs the master password or the code on a printable recovery sheet, which keeps working after the password changes.
- A computer started from a locked copy raises a Signal K warning, `notifications.backupCopyLocked`, and its page asks for the master password; everything comes back in a minute or two.
- After each copy, its free space is wiped with TRIM where the disk allows it; the page says when a disk can't.
- Copies made before the record of disks started now count in it.
- When the computer runs from one of its backup disks, that disk says so, instead of "not connected".
- In the folder chooser, a folder opens by clicking it, and what the copy needs is marked "always copied".
- A tip on labelling backup disks.
- The first start of a copy records it as the good copy it is. Before, the copy found the clone that made it still marked as running, and called it interrupted.
- A backup disk the desktop mounted by itself when it was plugged in is unmounted before a copy. Before, the copy refused to run, so a scheduled copy after replugging the disk was skipped.
- Clone now names the disk the copy goes to. With no backup disk connected, it says why, including when the computer runs from the backup disk itself, and lists the disks connected.
- When a copy ends, the page shows how it went: done and checked, skipped and why, or failed and why.
- Firefox's and Chromium's saved passwords go to the vault too.
- A backup disk is still known when it moves from its USB case into the computer: by its partition table id, as the case's serial number no longer shows.
- The master password box can show what is typed.

## 0.2.0

- After each copy, its file system is checked with fsck and its start-up files must point at the backup disk itself; a copy that fails is reported as failed.
- Disk health from SMART, also for NVMe disks, read once a day, with a Signal K warning when a disk reports problems.
- Telegram messages after each backup and a monthly report, through Alert Center's bot or one of its own. A message also when Signal K does not start again after a backup.
- A permanent record of every disk this computer has copied to, append only.
- An optional PIN for every action on the page.
- A "Back to Signal K" link, and the badge now reads "Your backup is up to date".
- Every disk is shown with your name for it, its model, serial number and size, also in the history.
- The page shows the disk this computer runs from, and a sticker when it runs from a backup copy: each copy now carries a note of when and from which disk it was made.
- Disks connected before are listed, with when they were last connected; a backup disk that is away shows when it was last connected.
- The next clone shows which disk it will go to.
- Folders not to copy can be chosen from a list sorted by size; folders the copy needs to start are refused.
- Guided Telegram setup: BotFather, token checked with Telegram, chat found by pressing Start.
- Now called Auto Diskclone Pro, everywhere: package signalk-auto-diskclone-pro, helper auto-diskclone-helper, /etc/auto-diskclone, /var/lib/auto-diskclone, auto-diskclone.* units.
- Every backup disk gets a short code, like 01-2026, to write on it; the page shows it as a tag and reminds you to label a disk that is away.
- Backup disks rest between copies: Linux stops them after a minute without use and starts them again when needed.
- Disk health also through USB enclosures for NVMe disks (JMicron, ASMedia, Realtek bridges).
- The folder chooser fits the window, with one scroll bar.
- The page in six numbered sections that fold away, only 1. Now open, each with a one-line summary; long explanations behind a title with an info button.
- 1. Now shows the system disk with its health and space, the backup disks with theirs, and the last and next clone.
- A warning, and a Telegram message, when a backup disk is unplugged; a disk that drops for a moment does not count.
- A speed test for every disk connected (USB speed, read speed, and write speed for backup disks), with a verdict, and a guide to choosing a backup disk.
- A PIN set from the page, kept as a hash, and a way to remove it from the plugin settings if forgotten.
- History of backups and of disks together; the folder chooser shows files too, and excluded folders that hold others link to their contents.

## 0.1.0

- First version: scheduled bootable copies with rpi-clone to one backup disk, or up to three that take turns, each with a name you choose; a page with the progress, disks, space, schedule, options, history and log; a warning when a clone fails or the newest good clone is too old.
