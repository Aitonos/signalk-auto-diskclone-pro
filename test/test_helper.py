import importlib.machinery
import importlib.util
import os
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
PATH = os.path.join(HERE, '..', 'helper', 'signalk-disk-clone-helper')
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
        self.assertEqual(helper.next_name([]), 'Disk 1')
        self.assertEqual(helper.next_name([{'name': 'Blue Samsung'}, {'name': 'Disk 1'}]), 'Disk 2')
        self.assertEqual(helper.next_name([{'name': 'Disk 2'}]), 'Disk 1')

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
