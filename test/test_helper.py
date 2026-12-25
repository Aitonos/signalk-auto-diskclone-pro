import importlib.machinery
import importlib.util
import os
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
PATH = os.path.join(HERE, '..', 'helper', 'auto-diskclone-helper')
loader = importlib.machinery.SourceFileLoader('helper', PATH)
spec = importlib.util.spec_from_loader('helper', loader)
helper = importlib.util.module_from_spec(spec)
loader.exec_module(helper)

A = {'id': 'serial:AAA', 'name': 'Disk 1'}
B = {'id': 'serial:BBB', 'name': 'Disk 2'}


class ChooseDisk(unittest.TestCase):
    def test_one_disk_gets_every_clone(self):
        state = {'serial:AAA': {'lastOk': '2026-12-13T03:40:00+00:00'}}
        self.assertEqual(helper.choose_disk([A], {'serial:AAA'}, state), A)

    def test_two_disks_take_turns(self):
        state = {'serial:AAA': {'lastOk': '2026-12-13T03:40:00+00:00'},
                 'serial:BBB': {'lastOk': '2026-12-06T03:40:00+00:00'}}
        self.assertEqual(helper.choose_disk([A, B], {'serial:AAA', 'serial:BBB'}, state), B)
        state['serial:BBB']['lastOk'] = '2026-12-20T03:40:00+00:00'
        self.assertEqual(helper.choose_disk([A, B], {'serial:AAA', 'serial:BBB'}, state), A)

    def test_a_never_cloned_disk_goes_first(self):
        state = {'serial:AAA': {'lastOk': '2026-12-13T03:40:00+00:00'}}
        self.assertEqual(helper.choose_disk([A, B], {'serial:AAA', 'serial:BBB'}, state), B)

    def test_only_the_connected_disk_when_the_other_is_away(self):
        state = {'serial:AAA': {'lastOk': '2026-12-13T03:40:00+00:00'}}
        self.assertEqual(helper.choose_disk([A, B], {'serial:AAA'}, state), A)

    def test_none_connected(self):
        self.assertIsNone(helper.choose_disk([A, B], {'serial:ZZZ'}, {}))

    def test_a_failed_try_does_not_count_as_a_copy(self):
        state = {'serial:AAA': {'lastOk': '2026-12-06T03:40:00+00:00'},
                 'serial:BBB': {'lastOk': '2026-12-13T03:40:00+00:00',
                                'lastAttempt': '2026-12-20T03:40:00+00:00', 'lastResult': 'failed'}}
        self.assertEqual(helper.choose_disk([A, B], {'serial:AAA', 'serial:BBB'}, state), A)


class Names(unittest.TestCase):
    def test_new_disks_get_the_first_free_number(self):
        self.assertEqual(helper.next_code([], '2026'), '01-2026')
        self.assertEqual(helper.next_code(['01-2026', None, 'Blue', '02-2026'], '2027'), '03-2027')
        self.assertEqual(helper.next_code(['09-2026'], '2026'), '10-2026')

    def test_names(self):
        self.assertEqual(helper.check_name('  Blue Samsung (home)  '), 'Blue Samsung (home)')
        self.assertEqual(helper.check_name('Disco de casa ñ'), 'Disco de casa ñ')
        for bad in ['', '   ', 'x' * 41, 'a"b', '<b>', 'two\nlines', 5]:
            with self.subTest(bad=bad), self.assertRaises(helper.Refused):
                helper.check_name(bad)

    def test_a_third_disk_kept_away_is_skipped_until_it_is_back(self):
        c = {'id': 'serial:CCC', 'name': 'At home'}
        state = {'serial:AAA': {'lastOk': '2026-12-13T03:40:00+00:00'},
                 'serial:BBB': {'lastOk': '2026-12-06T03:40:00+00:00'},
                 'serial:CCC': {'lastOk': '2026-09-01T03:40:00+00:00'}}
        self.assertEqual(helper.choose_disk([A, B, c], {'serial:AAA', 'serial:BBB'}, state), B)
        self.assertEqual(helper.choose_disk([A, B, c], {'serial:AAA', 'serial:BBB', 'serial:CCC'}, state), c)


class DiskId(unittest.TestCase):
    def test_serial_first(self):
        self.assertEqual(helper.disk_id({'serial': 'DD56', 'ptuuid': '67fcd33b'}), 'serial:DD56')

    def test_partition_table_without_serial(self):
        self.assertEqual(helper.disk_id({'serial': None, 'ptuuid': '67fcd33b'}), 'ptuuid:67fcd33b')

    def test_nothing_to_go_by(self):
        self.assertIsNone(helper.disk_id({'serial': '', 'ptuuid': None}))


class Settings(unittest.TestCase):
    def test_accepts_good_settings(self):
        out = helper.check_settings({'excludes': ['/home/pi/.cache/', '/home/pi/.signalk/.cache/kopia'],
                                     'stopDocker': False,
                                     'schedule': {'enabled': True, 'days': ['Sun', 'Wed'], 'time': '04:30'}})
        self.assertEqual(out['excludes'], ['/home/pi/.cache', '/home/pi/.signalk/.cache/kopia'])
        self.assertEqual(out['schedule']['days'], ['Wed', 'Sun'])
        self.assertEqual(helper.on_calendar(out['schedule']), 'Wed,Sun *-*-* 04:30:00')

    def test_refuses_what_could_break_the_clone_or_the_unit_file(self):
        bad = [
            {'excludes': ['relative/path']},
            {'excludes': ['/']},
            {'excludes': ['/home/../etc']},
            {'excludes': ['/home/pi\nOnCalendar=*']},
            {'excludes': '/home'},
            {'stopDocker': 'yes'},
            {'signalkPort': 0},
            {'signalkPort': True},
            {'schedule': {'enabled': True, 'days': [], 'time': '04:30'}},
            {'schedule': {'enabled': True, 'days': ['Sunday'], 'time': '04:30'}},
            {'schedule': {'enabled': True, 'days': ['Sun'], 'time': '4:30\n[Service]'}},
            {'schedule': {'enabled': 'true', 'days': ['Sun'], 'time': '04:30'}},
            [],
        ]
        for data in bad:
            with self.subTest(data=data), self.assertRaises(helper.Refused):
                helper.check_settings(data)

    def test_ignores_unknown_keys(self):
        self.assertEqual(helper.check_settings({'disks': [{'id': 'x'}]}), {})

    def test_ids_and_devices(self):
        self.assertEqual(helper.check_id('serial:DD564198838EA'), 'serial:DD564198838EA')
        self.assertEqual(helper.check_dev('/dev/sda'), '/dev/sda')
        for bad in ['DD56', 'serial:a b', 'serial:$(reboot)', '']:
            with self.subTest(bad=bad), self.assertRaises(helper.Refused):
                helper.check_id(bad)
        for bad in ['/dev/../etc/passwd', 'sda', '/dev/sda;reboot', '/dev/disk/by-id/x']:
            with self.subTest(bad=bad), self.assertRaises(helper.Refused):
                helper.check_dev(bad)


class Schedule(unittest.TestCase):
    S = {'enabled': True, 'days': ['Tue', 'Thu', 'Sun'], 'time': '04:30'}

    def at(self, text):
        from datetime import datetime
        return datetime.strptime(text, '%Y-%m-%d %H:%M')

    def test_a_copy_at_its_time_goes_ahead(self):
        self.assertTrue(helper.scheduled_now(self.S, self.at('2026-12-27 04:30')))  # Sunday
        self.assertTrue(helper.scheduled_now(self.S, self.at('2026-12-29 05:20')))  # Tuesday, late

    def test_a_copy_started_when_the_schedule_is_saved_is_skipped(self):
        # 26 December 2026, a Saturday: the timer fired when the schedule was saved
        self.assertFalse(helper.scheduled_now(self.S, self.at('2026-12-26 00:05')))
        self.assertFalse(helper.scheduled_now(self.S, self.at('2026-12-27 05:31')))
        self.assertFalse(helper.scheduled_now(self.S, self.at('2026-12-27 04:29')))

    def test_the_hour_after_a_time_late_in_the_day_runs_past_midnight(self):
        s = {'enabled': True, 'days': ['Sat'], 'time': '23:30'}
        self.assertTrue(helper.scheduled_now(s, self.at('2026-12-27 00:10')))
        self.assertFalse(helper.scheduled_now(s, self.at('2026-12-28 00:10')))

    def test_no_schedule_means_no_timer_copy(self):
        self.assertFalse(helper.scheduled_now(dict(self.S, enabled=False), self.at('2026-12-27 04:30')))
        self.assertFalse(helper.scheduled_now(None, self.at('2026-12-27 04:30')))


class Autopilot(unittest.TestCase):
    def fetcher(self, answers):
        def fetch(path):
            answer = answers[path]
            if isinstance(answer, Exception):
                raise answer
            return answer
        return fetch

    BASE = '/signalk/v2/api/vessels/self/autopilots'

    def test_disengaged(self):
        fetch = self.fetcher({self.BASE: (200, {'pypilot': {}}), self.BASE + '/pypilot': (200, {'engaged': False})})
        self.assertIsNone(helper.autopilot_verdict(fetch))

    def test_engaged(self):
        fetch = self.fetcher({self.BASE: (200, {'pypilot': {}}), self.BASE + '/pypilot': (200, {'engaged': True})})
        self.assertEqual(helper.autopilot_verdict(fetch), 'autopilot pypilot is engaged')

    def test_no_autopilot(self):
        self.assertIsNone(helper.autopilot_verdict(self.fetcher({self.BASE: (200, {})})))
        self.assertIsNone(helper.autopilot_verdict(self.fetcher({self.BASE: (404, None)})))

    def test_signalk_not_running(self):
        self.assertIsNone(helper.autopilot_verdict(self.fetcher({self.BASE: ConnectionRefusedError()})))

    def test_unknown_state_is_not_taken_as_safe(self):
        self.assertIn('401', helper.autopilot_verdict(self.fetcher({self.BASE: (401, None)})))
        fetch = self.fetcher({self.BASE: (200, {'pypilot': {}}), self.BASE + '/pypilot': (500, None)})
        self.assertIsNotNone(helper.autopilot_verdict(fetch))


class Partitions(unittest.TestCase):
    def test_partition_by_number(self):
        children = [{'name': 'sda1', 'path': '/dev/sda1'}, {'name': 'sda2', 'path': '/dev/sda2'}]
        numbers = {'sda1': '1', 'sda2': '2'}
        self.assertEqual(helper.partition_for(children, '2', numbers.get), '/dev/sda2')
        self.assertIsNone(helper.partition_for(children, '3', numbers.get))
        self.assertIsNone(helper.partition_for(children, None, numbers.get))

    def test_partition_number_from_sysfs(self):
        import tempfile
        with tempfile.TemporaryDirectory() as root:
            os.makedirs(os.path.join(root, 'nvme0n1p2'))
            with open(os.path.join(root, 'nvme0n1p2', 'partition'), 'w') as f:
                f.write('2\n')
            self.assertEqual(helper.partition_number('/dev/nvme0n1p2', root), '2')
            self.assertIsNone(helper.partition_number('/dev/sdz9', root))

    def test_mounted(self):
        self.assertTrue(helper.is_mounted({'mountpoints': [None], 'children': [{'mountpoints': ['/media/x']}]}))
        self.assertFalse(helper.is_mounted({'mountpoints': [None], 'children': [{'mountpoints': [None]}]}))


if __name__ == '__main__':
    unittest.main()


class Ledger(unittest.TestCase):
    def test_every_disk_stays_in_the_record(self):
        entries = [
            {'at': '2026-12-01T10:00:00+00:00', 'event': 'added', 'id': 'serial:AAA', 'name': 'Disk 1',
             'serial': 'AAA', 'model': 'Tech', 'size': 256000000000},
            {'at': '2026-12-06T04:40:00+00:00', 'event': 'copy', 'id': 'serial:AAA', 'name': 'Disk 1'},
            {'at': '2026-12-07T10:00:00+00:00', 'event': 'renamed', 'id': 'serial:AAA', 'name': 'Boat disk'},
            {'at': '2026-12-13T04:40:00+00:00', 'event': 'copy', 'id': 'serial:AAA', 'name': 'Boat disk'},
            {'at': '2026-12-14T10:00:00+00:00', 'event': 'removed', 'id': 'serial:AAA', 'name': 'Boat disk'},
            {'at': '2026-12-15T10:00:00+00:00', 'event': 'added', 'id': 'serial:BBB', 'name': 'Disk 2'},
            {'event': 'copy'},
        ]
        disks = helper.ledger_disks(entries)
        self.assertEqual([d['id'] for d in disks], ['serial:AAA', 'serial:BBB'])
        a = disks[0]
        self.assertEqual(a['names'], ['Disk 1', 'Boat disk'])
        self.assertEqual(a['copies'], 2)
        self.assertEqual(a['lastCopy'], '2026-12-13T04:40:00+00:00')
        self.assertFalse(a['active'])
        self.assertEqual(a['removedAt'], '2026-12-14T10:00:00+00:00')
        self.assertEqual(a['model'], 'Tech')
        self.assertTrue(disks[1]['active'])
        self.assertEqual(disks[1]['copies'], 0)

    def test_a_disk_added_again_is_active_again(self):
        entries = [{'at': '1', 'event': 'added', 'id': 'serial:AAA'},
                   {'at': '2', 'event': 'removed', 'id': 'serial:AAA'},
                   {'at': '3', 'event': 'added', 'id': 'serial:AAA'}]
        d = helper.ledger_disks(entries)[0]
        self.assertTrue(d['active'])
        self.assertIsNone(d['removedAt'])


NVME = {'model_name': 'NVMe 256', 'serial_number': 'X1', 'smart_status': {'passed': True},
        'temperature': {'current': 41}, 'power_on_time': {'hours': 1234},
        'nvme_smart_health_information_log': {'percentage_used': 3, 'media_errors': 0, 'available_spare': 100}}
ATA = {'model_name': 'SSD', 'smart_status': {'passed': True}, 'temperature': {'current': 30},
       'ata_smart_attributes': {'table': [{'id': 5, 'raw': {'value': 8}}, {'id': 197, 'raw': {'value': 0}},
                                          {'id': 198, 'raw': {'value': 0}}]}}
NONE = {'smartctl': {'messages': [{'string': '/dev/sda: Unknown USB bridge'}]}}


class Smart(unittest.TestCase):
    def test_nvme(self):
        s = helper.smart_summary(NVME)
        self.assertEqual(s['kind'], 'nvme')
        self.assertTrue(s['available'])
        self.assertEqual(s['problems'], [])
        self.assertEqual(helper.smart_line(s), 'healthy, 3% worn, 41 °C')

    def test_worn_out_nvme(self):
        data = dict(NVME, nvme_smart_health_information_log={'percentage_used': 95, 'media_errors': 2})
        s = helper.smart_summary(data)
        self.assertEqual(s['problems'], ['it has used 95% of its rated life', '2 media errors'])

    def test_ata_with_reallocated_sectors(self):
        s = helper.smart_summary(ATA)
        self.assertEqual(s['kind'], 'ata')
        self.assertEqual(s['problems'], ['8 reallocated sectors'])

    def test_failing(self):
        s = helper.smart_summary(dict(ATA, smart_status={'passed': False}))
        self.assertIn('the disk reports that it is failing', s['problems'])

    def test_usb_bridge_without_smart(self):
        s = helper.smart_summary(NONE)
        self.assertFalse(s['available'])
        self.assertEqual(s['note'], '/dev/sda: Unknown USB bridge')
        self.assertEqual(helper.smart_line(s), '/dev/sda: Unknown USB bridge')
        self.assertEqual(helper.smart_summary({})['note'], 'this disk does not report SMART values')


class Checks(unittest.TestCase):
    FSTAB = 'proc /proc proc defaults 0 0\nPARTUUID=67fcd33b-01 /boot/firmware vfat defaults 0 2\n' \
            'PARTUUID=67fcd33b-02 / ext4 defaults,noatime 0 1\n'

    def test_a_copy_that_points_at_itself(self):
        cmdline = 'console=tty1 root=PARTUUID=67fcd33b-02 rootfstype=ext4 fsck.repair=yes rootwait'
        self.assertEqual(helper.boot_check(cmdline, self.FSTAB, '67FCD33B'), [])

    def test_a_copy_that_points_at_this_computer(self):
        cmdline = 'root=PARTUUID=a1b2c3d4-02 rootwait'
        self.assertEqual(helper.boot_check(cmdline, self.FSTAB.replace('67fcd33b', 'a1b2c3d4'), '67fcd33b'),
                         ['its cmdline.txt points at another disk', 'its fstab points at another disk'])

    def test_cannot_tell(self):
        self.assertIsNone(helper.boot_check('root=/dev/sda2', '/dev/sda2 / ext4 0 1', '67fcd33b'))
        self.assertIsNone(helper.boot_check('root=PARTUUID=67fcd33b-02', '', None))

    def test_fsck_codes(self):
        self.assertEqual(helper.fsck_verdict(0), 'clean')
        self.assertEqual(helper.fsck_verdict(1), 'corrected')
        self.assertEqual(helper.fsck_verdict(2), 'corrected')
        self.assertEqual(helper.fsck_verdict(4), 'errors')
        self.assertEqual(helper.fsck_verdict(12), 'errors')
        self.assertEqual(helper.fsck_verdict(8), 'not checked')
        self.assertEqual(helper.fsck_verdict(-9), 'not checked')


TOKEN = '123456789:' + 'A' * 35
AC = {'enabled': True, 'configuration': {
    'notifiers': [{'name': 'Alertas Telegram', 'type': 'telegram', 'enabled': True, 'minSeverity': 'normal',
                   'botToken': TOKEN, 'chatId': '42'},
                  {'name': 'Off', 'type': 'telegram', 'enabled': False},
                  {'name': 'Mail', 'type': 'email', 'enabled': True}],
    'defaults': {'enabled': True, 'minSeverity': 'warn', 'notifiers': ['Alertas Telegram']}}}


class Telegram(unittest.TestCase):
    def test_own_bot_needs_token_and_chat(self):
        with self.assertRaises(helper.Refused):
            helper.check_telegram({'source': 'own', 'botToken': TOKEN}, helper.DEFAULT_TELEGRAM)
        out = helper.check_telegram({'source': 'own', 'botToken': TOKEN, 'chatId': '-100123'},
                                    helper.DEFAULT_TELEGRAM)
        self.assertEqual((out['source'], out['chatId']), ('own', '-100123'))

    def test_an_empty_token_keeps_the_stored_one(self):
        current = dict(helper.DEFAULT_TELEGRAM, source='own', botToken=TOKEN, chatId='42')
        out = helper.check_telegram({'botToken': '', 'monthly': False}, current)
        self.assertEqual(out['botToken'], TOKEN)
        self.assertFalse(out['monthly'])

    def test_bad_values(self):
        for bad in ({'source': 'mail'}, {'botToken': 'abc'}, {'chatId': 'x y'}, {'eachCopy': 'yes'},
                    {'notifier': 3}):
            with self.assertRaises(helper.Refused, msg=bad):
                helper.check_telegram(bad, helper.DEFAULT_TELEGRAM)
        with self.assertRaises(helper.Refused):
            helper.check_telegram([], helper.DEFAULT_TELEGRAM)

    def test_alert_center_notifiers(self):
        self.assertEqual([n['name'] for n in helper.alert_center_notifiers(AC)], ['Alertas Telegram'])
        self.assertEqual(helper.alert_center_notifiers(None), [])

    def test_alert_center_passes_warnings_on(self):
        self.assertEqual(helper.alert_center_forwards(AC), ['Alertas Telegram'])
        self.assertEqual(helper.alert_center_forwards(AC, 'alert'), [])
        self.assertEqual(helper.alert_center_forwards(dict(AC, enabled=False)), [])
        quiet = {'enabled': True, 'configuration': dict(AC['configuration'], defaults={'enabled': False})}
        self.assertEqual(helper.alert_center_forwards(quiet), [])

    def test_segment(self):
        self.assertEqual(helper.alert_center_segment('Telegram1'), 'Telegram1')
        seg = helper.alert_center_segment('Alertas Telegram')
        self.assertTrue(seg.startswith('AlertasTelegram'))
        self.assertEqual(len(seg), len('AlertasTelegram') + 8)

    def test_public_view_has_no_token(self):
        settings = dict(helper.DEFAULT_TELEGRAM, source='own', botToken=TOKEN, chatId='42')
        view = helper.telegram_public(settings, AC)
        self.assertNotIn(TOKEN, repr(view))
        self.assertTrue(view['tokenSet'])
        self.assertEqual(view['alertCenter']['notifiers'], ['Alertas Telegram'])


class Messages(unittest.TestCase):
    def test_copy_message(self):
        entry = {'kind': 'clone', 'startedAt': '2026-12-17T04:30:00+00:00', 'endedAt': '2026-12-17T04:38:20+00:00',
                 'result': 'ok'}
        disk = {'name': 'Disk 1', 'model': 'Tech', 'size': 256060514304}
        state = {'cloneSize': 250000000000, 'cloneFree': 173000000000, 'fsck': 'clean', 'bootOk': True}
        text = helper.copy_message('openplotter', entry, disk, state, helper.smart_summary(NVME), 'Sun 2026-12-20')
        self.assertIn('✅ Backup done on openplotter', text)
        self.assertIn('Disk 1 (Tech, 256 GB)', text)
        self.assertIn('Took 8 min 20 s, copying only what changed', text)
        self.assertIn('The copy takes 77 GB, 173 GB still free on the disk', text)
        self.assertIn('Check: file system clean, it will start', text)
        self.assertIn('Next backup: Sun 2026-12-20', text)

    def test_problem_message(self):
        entry = {'result': 'failed', 'reason': 'rpi-clone exited with 1', 'disk': {'name': 'Disk 2'}}
        now = helper.datetime(2026, 12, 17, tzinfo=helper.timezone.utc)
        text = helper.problem_message('openplotter', entry, '2026-12-10T04:40:00+00:00', now)
        self.assertEqual(text, '❌ Backup failed on openplotter\nDisk 2: rpi-clone exited with 1\n'
                               'Newest good copy: 6 days ago')

    def test_monthly_message(self):
        config = {'disks': [{'id': 'serial:AAA', 'name': 'Disk 1', 'model': 'Tech', 'size': 256060514304},
                            {'id': 'serial:BBB', 'name': 'Disk 2'}]}
        state = {'serial:AAA': {'lastOk': '2026-12-13T04:40:00+00:00', 'cloneFree': 173000000000}}
        ledger = [{'id': 'serial:OLD', 'names': ['Old disk'], 'model': 'Kingston', 'serial': 'K1',
                   'lastCopy': '2026-03-01T04:00:00+00:00', 'active': False}]
        now = helper.datetime(2026, 12, 17, tzinfo=helper.timezone.utc)
        text = helper.monthly_message('openplotter', config, state, ledger, {'system': helper.smart_summary(NVME)},
                                      None, now)
        self.assertIn('• Disk 1 (Tech, 256 GB): newest good copy 3 days ago, 173 GB free', text)
        self.assertIn('• Disk 2 (disk, ?): newest good copy never ⚠️', text)
        self.assertIn('• Old disk (Kingston, serial K1): last copy 2026-03-01', text)
        self.assertIn("This computer's disk: healthy, 3% worn, 41 °C", text)


class Folders(unittest.TestCase):
    NEEDED = helper.essentials({'signalkConfigDir': '/home/pi/.signalk'})

    def test_caches_and_downloads_may_be_left_out(self):
        for ok in ('/home/pi/.cache', '/home/pi/.signalk/.cache/kopia', '/home/pi/Downloads', '/var/cache',
                   '/var/lib/docker/volumes/old', '/opt/big'):
            self.assertIsNone(helper.exclude_problem(ok, self.NEEDED), ok)

    def test_what_the_copy_needs_is_refused(self):
        for bad in ('/', '/usr', '/usr/share', '/boot/firmware', '/etc', '/var', '/var/lib', '/home', '/home/pi',
                    '/home/pi/.signalk', '/root'):
            self.assertIsNotNone(helper.exclude_problem(bad, self.NEEDED), bad)

    def test_settings_refuse_it_too(self):
        with self.assertRaises(helper.Refused):
            helper.check_settings({'excludes': ['/home/pi']}, self.NEEDED)
        self.assertEqual(helper.check_settings({'excludes': ['/home/pi/Downloads/']}, self.NEEDED),
                         {'excludes': ['/home/pi/Downloads']})


class Origin(unittest.TestCase):
    def test_a_copy_knows_where_it_came_from(self):
        rec = helper.origin_record({'id': 'serial:NVME', 'model': 'NX-256', 'serial': 'NVME', 'size': 256, 'x': 1},
                                   {'id': 'serial:AAA', 'name': 'Clon OPV4', 'model': 'Tech', 'serial': 'AAA'},
                                   '2026-12-20T04:40:00+00:00')
        self.assertEqual(rec, {'copiedAt': '2026-12-20T04:40:00+00:00',
                               'from': {'id': 'serial:NVME', 'model': 'NX-256', 'serial': 'NVME', 'size': 256},
                               'to': {'id': 'serial:AAA', 'name': 'Clon OPV4', 'model': 'Tech', 'serial': 'AAA'}})


class OwnSnapshot(unittest.TestCase):
    ORIGIN = {'copiedAt': '2026-12-17T23:46:53+00:00'}

    def test_the_clone_that_made_this_copy_is_not_interrupted(self):
        status = {'state': 'running', 'kind': 'clone', 'startedAt': '2026-12-17T23:42:17+00:00'}
        self.assertTrue(helper.is_own_snapshot(status, self.ORIGIN))

    def test_a_later_clone_from_the_copy_was_interrupted(self):
        status = {'state': 'running', 'kind': 'clone', 'startedAt': '2026-12-19T04:30:00+00:00'}
        self.assertFalse(helper.is_own_snapshot(status, self.ORIGIN))

    def test_not_a_copy_or_not_running(self):
        running = {'state': 'running', 'kind': 'clone', 'startedAt': '2026-12-17T23:42:17+00:00'}
        self.assertFalse(helper.is_own_snapshot(running, None))
        self.assertFalse(helper.is_own_snapshot({**running, 'state': 'idle'}, self.ORIGIN))

    def test_a_newly_prepared_disk_is_its_own_copy_too(self):
        status = {'state': 'running', 'kind': 'prepare', 'startedAt': '2026-12-17T22:00:00+00:00'}
        self.assertTrue(helper.is_own_snapshot(status, self.ORIGIN))


class DesktopMount(unittest.TestCase):
    def disk(self, *points):
        return {'path': '/dev/sda', 'mountpoints': [None],
                'children': [{'path': f'/dev/sda{i + 1}', 'mountpoints': [p]} for i, p in enumerate(points)]}

    def test_mounted_by_the_desktop_on_plugging_in(self):
        self.assertTrue(helper.desktop_mounted_only(self.disk('/media/pi/bootfs', '/media/pi/rootfs')))
        self.assertTrue(helper.desktop_mounted_only(self.disk('/run/media/pi/rootfs', None)))

    def test_mounted_on_purpose_is_left_alone(self):
        self.assertFalse(helper.desktop_mounted_only(self.disk('/media/pi/bootfs', '/mnt/clone')))
        self.assertFalse(helper.desktop_mounted_only(self.disk('/srv/data')))

    def test_not_mounted(self):
        self.assertFalse(helper.desktop_mounted_only(self.disk(None, None)))
        self.assertEqual(helper.release_desktop_mount(self.disk(None), print)['path'], '/dev/sda')

    def test_mounted_on_purpose_refuses(self):
        with self.assertRaises(helper.Refused):
            helper.release_desktop_mount(self.disk('/mnt/clone'), print)


class BrowserPasswords(unittest.TestCase):
    def test_firefox_saved_passwords_go_to_the_vault(self):
        import tempfile
        with tempfile.TemporaryDirectory() as root:
            prof = os.path.join(root, 'home', 'pi', '.mozilla', 'firefox', 'abc.default-release')
            os.makedirs(prof)
            for name in ('logins.json', 'key4.db', 'places.sqlite'):
                with open(os.path.join(prof, name), 'w') as f:
                    f.write('x')
            found = dict(helper.vault_targets(root, {}))
            base = 'home/pi/.mozilla/firefox/abc.default-release/'
            self.assertEqual(found.get(base + 'logins.json'), 'remove')
            self.assertEqual(found.get(base + 'key4.db'), 'remove')
            self.assertNotIn(base + 'places.sqlite', found)


class TelegramSetup(unittest.TestCase):
    def test_the_last_chat_that_wrote(self):
        updates = [{'message': {'chat': {'id': 1, 'first_name': 'Old'}}},
                   {'my_chat_member': {}},
                   {'message': {'chat': {'id': 42, 'first_name': 'Carlos'}}}]
        self.assertEqual(helper.latest_chat(updates), {'id': '42', 'name': 'Carlos'})
        self.assertIsNone(helper.latest_chat([]))
        self.assertEqual(helper.latest_chat([{'message': {'chat': {'id': -100, 'title': 'Boat'}}}]),
                         {'id': '-100', 'name': 'Boat'})


class Speed(unittest.TestCase):
    def test_a_good_usb3_ssd(self):
        self.assertEqual(helper.speed_verdict(5000, 380.0, 290.0, None), ('good', []))

    def test_usb2_is_slow(self):
        verdict, notes = helper.speed_verdict(480, 40.0, None, None)
        self.assertEqual(verdict, 'slow')
        self.assertIn('USB 2', notes[0])

    def test_a_cheap_flash_drive_is_unsuitable(self):
        verdict, notes = helper.speed_verdict(5000, 120.0, 8.0, None)
        self.assertEqual(verdict, 'unsuitable')
        self.assertIn('writes at only 8 MB/s', notes[0])

    def test_errors_are_unsuitable(self):
        self.assertEqual(helper.speed_verdict(5000, None, None, 'Input/output error')[0], 'unsuitable')

    @unittest.skipIf(os.name == 'nt', 'sysfs paths have colons, which Windows does not allow')
    def test_usb_link_from_sysfs(self):
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            dev = os.path.join(tmp, 'devices', 'usb4', '4-1')
            iface = os.path.join(dev, '4-1:1.0')
            scsi = os.path.join(iface, 'host0', 'target0:0:0', '0:0:0:0')
            block = os.path.join(scsi, 'block', 'sda')
            os.makedirs(block)
            os.makedirs(os.path.join(tmp, 'drivers', 'sd'))
            os.makedirs(os.path.join(tmp, 'drivers', 'uas'))
            with open(os.path.join(dev, 'speed'), 'w') as f:
                f.write('5000\n')
            try:
                os.symlink(os.path.join(tmp, 'drivers', 'uas'), os.path.join(iface, 'driver'))
                os.symlink(os.path.join(tmp, 'drivers', 'sd'), os.path.join(scsi, 'driver'))
                os.makedirs(os.path.join(tmp, 'sys_block'))
                os.symlink(block, os.path.join(tmp, 'sys_block', 'sda'))
            except (OSError, NotImplementedError):
                self.skipTest('no symlinks here')
            self.assertEqual(helper.usb_link('sda', os.path.join(tmp, 'sys_block')), (5000, 'uas'))


class Rest(unittest.TestCase):
    @unittest.skipIf(os.name == 'nt', 'sysfs paths have colons, which Windows does not allow')
    def test_usb_device_dir(self):
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            dev = os.path.join(tmp, 'devices', 'usb4', '4-1')
            block = os.path.join(dev, '4-1:1.0', 'host0', 'block', 'sda')
            os.makedirs(block)
            open(os.path.join(dev, 'speed'), 'w').write('5000')
            os.makedirs(os.path.join(tmp, 'sys_block'))
            os.symlink(block, os.path.join(tmp, 'sys_block', 'sda'))
            self.assertEqual(helper.usb_device_dir('sda', os.path.join(tmp, 'sys_block')), os.path.realpath(dev))


class LedgerBackfill(unittest.TestCase):
    def test_copies_from_before_the_record_are_found_once(self):
        history = [
            {'startedAt': '2026-12-17T19:00:57+00:00', 'result': 'ok', 'disk': A},
            {'startedAt': '2026-12-16T19:00:49+00:00', 'result': 'failed', 'disk': A},
            {'startedAt': '2026-12-15T19:00:00+00:00', 'result': 'ok', 'disk': A},
        ]
        entries = [{'event': 'copy', 'id': A['id'], 'startedAt': '2026-12-17T19:00:57+00:00'}]
        missing = helper.missing_copies(entries, history)
        self.assertEqual([h['startedAt'] for h in missing], ['2026-12-15T19:00:00+00:00'])

    def test_last_copy_is_the_newest_whatever_the_order(self):
        entries = [{'event': 'copy', 'id': 'x', 'at': '2026-12-18T10:00:00+00:00'},
                   {'event': 'copy', 'id': 'x', 'at': '2026-12-16T10:00:00+00:00'}]
        d = helper.ledger_disks(entries)[0]
        self.assertEqual((d['copies'], d['lastCopy']), (2, '2026-12-18T10:00:00+00:00'))


class Vault(unittest.TestCase):
    def test_redact_empties_only_secret_values(self):
        data = {'enabled': True, 'configuration': {'botToken': 'abc', 'chatId': '42', 'port': 1883,
                                                   'MQTT': {'password': 'p', 'host': 'h'},
                                                   'list': [{'apiKey': 'k'}], 'emptyToken': ''}}
        out, changed = helper.redact(data)
        self.assertTrue(changed)
        c = out['configuration']
        self.assertEqual((c['botToken'], c['chatId'], c['MQTT'], c['list'][0]['apiKey'], c['port']),
                         ('', '42', {'password': '', 'host': 'h'}, '', 1883))
        self.assertFalse(helper.redact({'enabled': True, 'configuration': {'pinHash': 'x'}})[1])

    def test_recovery_code_reads_back_from_how_people_type_it(self):
        code = 'ABCD0123EFGH4567JKMN89PQ'
        typed = 'abcd-o123 efgh-4567-jkmn-89pq'
        self.assertEqual(helper.normalize_recovery(typed), code)
        self.assertEqual(helper.normalize_recovery('too short'), '')
        self.assertEqual(helper.show_recovery(code), 'ABCD-0123-EFGH-4567-JKMN-89PQ')

    def make_root(self, tmp):
        files = {
            'var/lib/tailscale/tailscaled.state': 'ts',
            'var/lib/tailscale/derpmap.cached.json': 'map',
            'etc/ssh/ssh_host_ed25519_key': 'hk', 'etc/ssh/ssh_host_ed25519_key.pub': 'hkpub',
            'etc/NetworkManager/system-connections/boat.nmconnection': 'psk=wifi',
            'home/pi/.ssh/id_ed25519': 'priv', 'home/pi/.ssh/id_ed25519.pub': 'pub',
            'home/pi/.ssh/authorized_keys': 'auth',
            'home/pi/.npmrc': 'token', 'home/pi/.config/gh/hosts.yml': 'gh',
            'home/pi/ha/config/.storage/core.config_entries': 'entries',
            'home/pi/ha/config/.storage/auth': 'haauth', 'home/pi/ha/config/.storage/onboarding': 'done',
            'home/pi/ha/config/secrets.yaml': 'pw: x', 'home/pi/ha/config/configuration.yaml': 'cfg',
            'home/pi/.signalk/security-secret.key': 'ab' * 256, 'home/pi/.signalk/security-secret.key.bak': 'ab' * 256,
            'home/pi/.signalk/security.json': '{"users": []}',
            'home/pi/.signalk/plugin-config-data/alerts.json': '{"enabled": true, "configuration": {"botToken": "t"}}',
            'home/pi/.signalk/plugin-config-data/plain.json': '{"enabled": true, "configuration": {"port": 1}}',
            'home/pi/.signalk/plugin-config-data/signalk-auto-diskclone-pro.json': '{"configuration": {"secretThing": "keep"}}',
            'home/pi/.signalk/plugin-config-data/signalk-backup/kopia-config.kopia-password': 'kp',
            'home/pi/.signalk/node_modules/x/token.js': 'code',
            'home/pi/notes.txt': 'mine',
        }
        for rel, text in files.items():
            full = os.path.join(tmp, *rel.split('/'))
            os.makedirs(os.path.dirname(full), exist_ok=True)
            with open(full, 'w', encoding='utf-8') as f:
                f.write(text)
        return files

    def test_targets_cover_the_secrets_and_leave_the_rest(self):
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            self.make_root(tmp)
            config = {'signalkConfigDir': '/home/pi/.signalk', 'vaultExtra': ['/home/pi/notes.txt']}
            t = dict(helper.vault_targets(tmp, config))
            self.assertEqual(t['var/lib/tailscale/tailscaled.state'], 'remove')
            self.assertEqual(t['etc/ssh/ssh_host_ed25519_key'], 'hostkey')
            self.assertEqual(t['home/pi/.signalk/security-secret.key.bak'], 'fresh')
            self.assertEqual(t['home/pi/.signalk/plugin-config-data/alerts.json'], 'redact')
            for rel in ('home/pi/.ssh/id_ed25519', 'home/pi/.npmrc', 'home/pi/.config/gh/hosts.yml',
                        'home/pi/ha/config/.storage/auth', 'home/pi/ha/config/secrets.yaml',
                        'home/pi/.signalk/plugin-config-data/signalk-backup/kopia-config.kopia-password',
                        'home/pi/notes.txt'):
                self.assertEqual(t.get(rel), 'remove', rel)
            for rel in ('etc/NetworkManager/system-connections/boat.nmconnection', 'home/pi/.ssh/id_ed25519.pub',
                        'home/pi/.ssh/authorized_keys', 'home/pi/ha/config/.storage/onboarding',
                        'home/pi/.signalk/security.json', 'home/pi/.signalk/plugin-config-data/plain.json',
                        'home/pi/.signalk/plugin-config-data/signalk-auto-diskclone-pro.json',
                        'home/pi/.signalk/node_modules/x/token.js', 'var/lib/tailscale/derpmap.cached.json'):
                self.assertNotIn(rel, t)

    @unittest.skipUnless(__import__('shutil').which('openssl'), 'needs openssl')
    def test_seal_then_open_with_password_and_with_recovery_sheet(self):
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            root = os.path.join(tmp, 'copy')
            keys = os.path.join(tmp, 'keys')
            files = self.make_root(root)
            meta, recovery = helper.vault_create('a long master password', keys)
            self.assertEqual(len(recovery), 29)
            with self.assertRaises(helper.Refused):
                helper.vault_create('another long one', keys)
            with self.assertRaises(helper.Refused):
                helper.check_password('short')
            config = {'signalkConfigDir': '/home/pi/.signalk'}
            said = []
            out = helper.vault_seal(root, config, said.append, keys)
            self.assertEqual(out['vault'], 'locked', said)
            gone = os.path.join(root, 'var', 'lib', 'tailscale', 'tailscaled.state')
            self.assertFalse(os.path.exists(gone))
            self.assertFalse(os.path.exists(os.path.join(root, 'home', 'pi', '.ssh', 'id_ed25519')))
            secret = helper.read_text(os.path.join(root, 'home', 'pi', '.signalk', 'security-secret.key'))
            self.assertEqual(len(secret), 512)
            self.assertNotEqual(secret, files['home/pi/.signalk/security-secret.key'])
            alerts = os.path.join(root, 'home', 'pi', '.signalk', 'plugin-config-data', 'alerts.json')
            self.assertEqual(helper.read_json(alerts, {})['configuration']['botToken'], '')
            self.assertTrue(helper.read_json(alerts, {})['enabled'])
            sealed = os.path.join(root, *helper.SEALED_DIR.lstrip('/').split('/'))
            raw = helper.read_bytes(os.path.join(sealed, 'data.bin'))
            self.assertNotIn(b'haauth', raw)

            self.assertEqual(helper.open_private('wrong password!', keys), (None, None))
            for secret_text, kind in (('a long master password', 'password'), (recovery.lower(), 'recovery')):
                private, by = helper.open_private(secret_text, keys)
                self.assertEqual(by, kind)
            info = helper.read_json(os.path.join(sealed, 'sealed.json'), {})
            data = helper.open_sealed(sealed, private, info)
            tar = os.path.join(tmp, 'restore.tar.gz')
            helper.write_bytes(tar, data)
            back = os.path.join(tmp, 'back')
            restored = helper.restore_tar(tar, back)
            self.assertEqual(sorted(restored), sorted(info['files']))
            for rel in restored:
                with open(os.path.join(back, *rel.split('/')), encoding='utf-8') as f:
                    self.assertEqual(f.read(), files[rel], rel)

            helper.vault_change(recovery, 'a brand new password', keys)
            self.assertEqual(helper.open_private('a brand new password', keys)[1], 'password')
            self.assertEqual(helper.open_private('a long master password', keys), (None, None))
            self.assertEqual(helper.open_private(recovery, keys)[1], 'recovery')


class Trim(unittest.TestCase):
    def test_only_when_the_disk_says_it_can(self):
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            for name, value in (('sda', '0'), ('sdb', '2147450880')):
                os.makedirs(os.path.join(tmp, name, 'queue'))
                helper.write_bytes(os.path.join(tmp, name, 'queue', 'discard_max_bytes'), value.encode())
            self.assertFalse(helper.trim_supported('sda', tmp))
            self.assertTrue(helper.trim_supported('sdb', tmp))
            self.assertFalse(helper.trim_supported('sdc', tmp))
