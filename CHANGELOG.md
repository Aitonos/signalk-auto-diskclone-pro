# Changelog

## 0.2.0

- After each copy, its file system is checked with fsck and its start-up files must point at the backup disk itself; a copy that fails is reported as failed.
- Disk health from SMART, also for NVMe disks, read once a day, with a Signal K warning when a disk reports problems.
- Telegram messages after each backup and a monthly report, through Alert Center's bot or one of its own. A message also when Signal K does not start again after a backup.
- A permanent record of every disk this computer has copied to, append only.
- An optional PIN for every action on the page.
- A "Back to Signal K" link, and the badge now reads "Your backup is up to date".

## 0.1.0

- First version: scheduled bootable copies with rpi-clone to one backup disk, or up to three that take turns, each with a name you choose; a page with the progress, disks, space, schedule, options, history and log; a warning when a clone fails or the newest good clone is too old.
