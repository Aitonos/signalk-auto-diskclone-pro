const { test } = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const makePlugin = require('..')

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.parse('2026-12-20T12:00:00Z')
const config = { disks: [{ id: 'serial:AAA', name: 'Disk 1' }, { id: 'serial:BBB', name: 'Disk 2' }] }

test('no backup disk is not an alarm', () => {
  const a = makePlugin.assess({ config: { disks: [] }, history: [], diskState: {}, now: NOW, maxDays: 14 })
  assert.strictEqual(a.state, 'normal')
})

test('a recent clone on either disk is fine', () => {
  const diskState = { 'serial:AAA': { lastOk: new Date(NOW - 20 * DAY).toISOString() }, 'serial:BBB': { lastOk: new Date(NOW - 3 * DAY).toISOString() } }
  const a = makePlugin.assess({ config, history: [{ result: 'ok' }], diskState, now: NOW, maxDays: 14 })
  assert.strictEqual(a.state, 'normal')
})

test('warns when the newest good clone is too old', () => {
  const diskState = { 'serial:AAA': { lastOk: new Date(NOW - 20 * DAY).toISOString() } }
  const a = makePlugin.assess({ config, history: [{ result: 'skipped' }], diskState, now: NOW, maxDays: 14 })
  assert.strictEqual(a.state, 'warn')
  assert.match(a.message, /20 days old/)
})

test('a failed clone warns even when another copy is recent', () => {
  const diskState = { 'serial:AAA': { lastOk: new Date(NOW - DAY).toISOString() } }
  const a = makePlugin.assess({ config, history: [{ result: 'failed', reason: 'rpi-clone exited with 1' }], diskState, now: NOW, maxDays: 14 })
  assert.strictEqual(a.state, 'warn')
  assert.match(a.message, /failed: rpi-clone exited with 1/)
})

test('the age warning can be turned off', () => {
  const a = makePlugin.assess({ config, history: [], diskState: {}, now: NOW, maxDays: 0 })
  assert.strictEqual(a.state, 'normal')
})

test('disk ids match the helper', () => {
  assert.strictEqual(makePlugin.diskId({ serial: ' DD56 ', ptuuid: '67fcd33b' }), 'serial:DD56')
  assert.strictEqual(makePlugin.diskId({ serial: null, ptuuid: '67fcd33b' }), 'ptuuid:67fcd33b')
  assert.strictEqual(makePlugin.diskId({}), null)
})

test('a backup disk moved from its USB case into the computer is still known', () => {
  const config = { disks: [{ id: 'serial:DD56', ptuuid: '67fcd33b', name: 'Clon OPV4' }] }
  // In its case: the case's serial number.
  assert.strictEqual(makePlugin.systemBackupOf(config, { id: 'serial:DD56', ptuuid: '67fcd33b' }).name, 'Clon OPV4')
  // In the computer's own slot: the disk's own serial, the same partition table id.
  assert.strictEqual(makePlugin.systemBackupOf(config, { id: 'serial:Z0TP', ptuuid: '67fcd33b' }).name, 'Clon OPV4')
  // The original disk.
  assert.strictEqual(makePlugin.systemBackupOf(config, { id: 'serial:0038', ptuuid: '2962ddf9' }), null)
  assert.strictEqual(makePlugin.systemBackupOf(config, null), null)
})

// A router that records the handlers, and a response that records the answer.
const routerFor = (plugin) => {
  const routes = {}
  const router = {
    get: (p, h) => { routes['GET ' + p] = h },
    post: (p, h) => { routes['POST ' + p] = h }
  }
  plugin.registerWithRouter(router)
  return routes
}
const call = (handler, body, headers = {}) => new Promise((resolve) => {
  const res = {
    code: 200,
    status (c) { this.code = c; return this },
    json (data) { resolve({ code: this.code, data }) },
    type () { return this },
    send (data) { resolve({ code: this.code, data }) }
  }
  handler({ body, headers }, res)
})

const setup = (options) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'disk-clone-'))
  const configFile = path.join(dir, 'config.json')
  fs.writeFileSync(configFile, JSON.stringify({ ...config, schedule: { enabled: true, days: ['Sun'], time: '04:30' } }))
  fs.writeFileSync(path.join(dir, 'history.json'), JSON.stringify([{ result: 'ok', endedAt: '2026-12-20T03:42:00+00:00' }]))
  fs.writeFileSync(path.join(dir, 'disks.json'), JSON.stringify({ 'serial:AAA': { lastOk: '2026-12-20T03:42:00+00:00' } }))
  const calls = []
  const flags = {}
  const lsblk = {
    blockdevices: [
      { name: 'nvme0n1', path: '/dev/nvme0n1', type: 'disk', size: 256e9, serial: 'BOOT', mountpoints: [null], children: [{ mountpoints: ['/'] }] },
      { name: 'sda', path: '/dev/sda', type: 'disk', size: 256e9, model: 'Tech', serial: 'AAA', tran: 'usb', mountpoints: [null] },
      { name: 'sdb', path: '/dev/sdb', type: 'disk', size: 500e9, model: 'Other', serial: 'CCC', tran: 'usb', mountpoints: ['/media/pi/x'] }
    ]
  }
  const run = async (file, args, timeout, input) => {
    calls.push([file, ...args])
    if (input) calls.input = input
    if (file === 'sudo' && args[2] === 'vault-check') return JSON.parse(input).password === 'right one here' ? { code: 0, stdout: '{"ok":true,"by":"password"}', stderr: '' } : { code: 3, stdout: '', stderr: 'That is neither the master password nor the code on the recovery sheet.' }
    if (file === 'findmnt') return { code: 0, stdout: '/dev/nvme0n1p2\n', stderr: '' }
    if (file === 'lsblk' && args[0] === '-n') return { code: 0, stdout: 'nvme0n1\n', stderr: '' }
    if (file === 'lsblk') {
      const shown = { blockdevices: lsblk.blockdevices.filter((d) => !(flags.plugin && flags.plugin.hideAAA && d.serial === 'AAA')) }
      return { code: 0, stdout: JSON.stringify(shown), stderr: '' }
    }
    if (file === 'systemctl') return { code: 0, stdout: 'Sun 2026-12-27 04:30:00 CET\n', stderr: '' }
    if (file === 'sudo' && args[2] === 'version') return { code: 0, stdout: '9\n', stderr: '' }
    if (file === 'sudo' && args[2] === 'set' && args[3].includes('"time":"4:30"')) return { code: 3, stdout: '', stderr: 'schedule.time must be HH:MM' }
    return { code: 0, stdout: '', stderr: '' }
  }
  const messages = []
  const app = { handleMessage: (id, delta) => messages.push(delta), setPluginStatus () {} }
  const ticks = []
  const every = (fn) => { ticks.push(fn); return null }
  const plugin = makePlugin(app, { run, now: () => NOW, stateDir: dir, configFile, helper: __filename, every, dataDir: path.join(dir, 'data') })
  plugin.ticks = ticks
  flags.plugin = plugin
  if (options) plugin.start(options)
  return { plugin, calls, messages, dir, routes: routerFor(plugin) }
}

test('the state lists the disks, leaving out the one the system runs from', async () => {
  const { routes } = setup()
  const { code, data } = await call(routes['GET /state'])
  assert.strictEqual(code, 200)
  assert.strictEqual(data.setup, 'ok')
  assert.deepStrictEqual(data.disks.map((d) => [d.name, d.backup, d.mounted]), [['sda', true, false], ['sdb', false, true]])
  assert.strictEqual(data.nextRun, 'Sun 2026-12-27 04:30:00 CET')
  assert.strictEqual(data.alarm.state, 'normal')
})

test('actions go to the helper through sudo, and its refusal comes back', async () => {
  const { routes, calls } = setup()
  assert.strictEqual((await call(routes['POST /clone'], {})).code, 200)
  assert.deepStrictEqual(calls.at(-1), ['sudo', '-n', __filename, 'start'])
  await call(routes['POST /prepare'], { id: 'serial:CCC', path: '/dev/sdb' })
  assert.deepStrictEqual(calls.at(-1), ['sudo', '-n', __filename, 'prepare', 'serial:CCC', '/dev/sdb'])
  assert.strictEqual((await call(routes['POST /prepare'], { id: 5 })).code, 400)
  await call(routes['POST /rename'], { id: 'serial:AAA', name: 'Blue Samsung' })
  assert.deepStrictEqual(calls.at(-1), ['sudo', '-n', __filename, 'rename', 'serial:AAA', 'Blue Samsung'])
  const refused = await call(routes['POST /settings'], { schedule: { enabled: true, days: ['Sun'], time: '4:30' }, disks: [] })
  assert.strictEqual(refused.code, 400)
  assert.strictEqual(refused.data.error, 'schedule.time must be HH:MM')
  assert.ok(!calls.at(-1)[3].includes('disks'), 'only the settings the page may change are passed on')
})

test('a warning is published once, and again only when it changes', () => {
  const { plugin, messages, dir } = setup()
  plugin.start({ maxDays: 14 })
  const tick = plugin.ticks.at(-1)
  tick()
  tick()
  assert.strictEqual(messages.length, 1)
  assert.strictEqual(messages[0].updates[0].values[0].value.state, 'normal')
  fs.writeFileSync(path.join(dir, 'history.json'), JSON.stringify([{ result: 'failed', reason: 'disk gone' }]))
  tick()
  tick()
  assert.strictEqual(messages.length, 2)
  assert.strictEqual(messages[1].updates[0].values[0].value.state, 'warn')
  assert.deepStrictEqual(messages[1].updates[0].values[0].value.method, ['visual'])
  plugin.stop()
})

test('the record of disks keeps every disk, also removed ones', () => {
  const disks = makePlugin.ledgerDisks([
    { at: '1', event: 'added', id: 'serial:AAA', name: 'Disk 1', model: 'Tech' },
    { at: '2', event: 'copy', id: 'serial:AAA', name: 'Disk 1' },
    { at: '3', event: 'renamed', id: 'serial:AAA', name: 'Boat disk' },
    { at: '4', event: 'removed', id: 'serial:AAA', name: 'Boat disk' },
    { at: '5', event: 'copy' }
  ])
  assert.deepStrictEqual(disks, [{ id: 'serial:AAA', names: ['Disk 1', 'Boat disk'], firstSeen: '1', lastCopy: '2', copies: 1, active: false, removedAt: '4', model: 'Tech' }])
})

test('SMART problems on any disk give a health warning', () => {
  const smart = { system: { problems: [] }, disks: { 'serial:AAA': { problems: ['8 reallocated sectors'] } } }
  assert.strictEqual(makePlugin.assessHealth({ smart, config }).state, 'warn')
  assert.match(makePlugin.assessHealth({ smart, config }).message, /Disk 1: 8 reallocated sectors/)
  assert.strictEqual(makePlugin.assessHealth({ smart: { system: { problems: [] }, disks: {} }, config }).state, 'normal')
})

test('the state shows the record, SMART and Telegram, and marks disks used before', async () => {
  const { routes, dir } = setup()
  fs.writeFileSync(path.join(dir, 'ledger.jsonl'), [
    JSON.stringify({ at: '1', event: 'added', id: 'serial:CCC', name: 'Old disk' }),
    JSON.stringify({ at: '2', event: 'removed', id: 'serial:CCC', name: 'Old disk' }),
    'broken line'
  ].join('\n') + '\n')
  fs.writeFileSync(path.join(dir, 'smart.json'), JSON.stringify({ at: new Date(NOW).toISOString(), system: { problems: [] }, disks: {} }))
  fs.writeFileSync(path.join(dir, 'telegram.json'), JSON.stringify({ source: 'off', tokenSet: false }))
  const { data } = await call(routes['GET /state'])
  assert.deepStrictEqual(data.ledger.map((d) => [d.id, d.active]), [['serial:CCC', false]])
  assert.deepStrictEqual(data.disks.find((d) => d.name === 'sdb').usedBefore, ['Old disk'])
  assert.strictEqual(data.health.state, 'normal')
  assert.strictEqual(data.telegram.source, 'off')
  assert.strictEqual(data.pinRequired, false)
})

test('only the Telegram settings the page may change are passed on', async () => {
  const { routes, calls } = setup()
  await call(routes['POST /telegram'], { source: 'own', chatId: '42', botToken: 'x', evil: 1 })
  assert.deepStrictEqual(calls.at(-1).slice(0, 4), ['sudo', '-n', __filename, 'telegram-set'])
  assert.deepStrictEqual(JSON.parse(calls.at(-1)[4]), { source: 'own', chatId: '42', botToken: 'x' })
  await call(routes['POST /telegram-test'], {})
  assert.deepStrictEqual(calls.at(-1), ['sudo', '-n', __filename, 'telegram-test'])
})

test('with a PIN, actions need it, looking does not, and wrong tries lock it for a while', async () => {
  const { plugin, routes, calls } = setup({ maxDays: 14, pinHash: makePlugin.hashPin('4321') })
  assert.strictEqual((await call(routes['GET /state'])).data.pinRequired, true)
  const before = calls.length
  const none = await call(routes['POST /clone'], {})
  assert.strictEqual(none.code, 403)
  assert.strictEqual(calls.length, before, 'nothing reached the helper')
  assert.strictEqual((await call(routes['POST /clone'], {}, { 'x-diskclone-pin': '4321' })).code, 200)
  for (let i = 0; i < 5; i++) await call(routes['POST /clone'], {}, { 'x-diskclone-pin': '0000' })
  const locked = await call(routes['POST /clone'], {}, { 'x-diskclone-pin': '4321' })
  assert.strictEqual(locked.code, 429)
  plugin.stop()
})

test('SMART is read when its reading is a day old', () => {
  const { plugin, calls } = setup({ maxDays: 14 })
  assert.ok(calls.some((c) => c[0] === 'sudo' && c[3] === 'smart'))
  plugin.stop()
})

test('the state names the disk this computer runs from, and disks seen before', async () => {
  const { routes, dir } = setup()
  fs.mkdirSync(path.join(dir, 'data'))
  fs.writeFileSync(path.join(dir, 'data', 'seen.json'), JSON.stringify({
    'serial:OLD': { id: 'serial:OLD', model: 'Kingston', serial: 'OLD', lastSeen: '2026-11-01T10:00:00.000Z' },
    'serial:BBB': { id: 'serial:BBB', model: 'Blue', serial: 'BBB', lastSeen: '2026-12-01T10:00:00.000Z' }
  }))
  const { data } = await call(routes['GET /state'])
  assert.deepStrictEqual([data.system.model, data.system.serial], ['', 'BOOT'])
  assert.deepStrictEqual(data.before.map((d) => d.id), ['serial:OLD'], 'a backup disk is not listed as a disk seen before')
  assert.strictEqual(data.lastSeen['serial:BBB'], '2026-12-01T10:00:00.000Z')
  assert.strictEqual(data.lastSeen['serial:AAA'], new Date(NOW).toISOString())
  assert.strictEqual(data.origin, null)
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'data', 'seen.json'), 'utf8'))
  assert.ok(saved['serial:CCC'], 'connected disks are remembered')
})

test('running from a backup copy is recognised', async () => {
  const { routes, dir } = setup()
  fs.writeFileSync(path.join(dir, 'origin.json'), JSON.stringify({ copiedAt: '2026-12-20T04:40:00+00:00', from: { model: 'NX-256' }, to: { id: 'serial:BOOT', name: 'Clon OPV4' } }))
  const { data } = await call(routes['GET /state'])
  assert.strictEqual(data.origin.to.name, 'Clon OPV4')
})

test('folder sizes and the Telegram setup pass the helper answer on', async () => {
  const { routes, calls } = setup()
  const r = await new Promise((resolve) => {
    const res = { code: 200, status (c) { this.code = c; return this }, json (d) { resolve({ code: this.code, data: d }) } }
    routes['GET /sizes']({ query: { path: '/home/pi' } }, res)
  })
  assert.strictEqual(r.code, 200)
  assert.deepStrictEqual(calls.at(-1), ['sudo', '-n', __filename, 'sizes', '/home/pi'])
  await call(routes['POST /telegram-token'], { token: ' 123:abc ' })
  assert.deepStrictEqual(calls.at(-1), ['sudo', '-n', __filename, 'telegram-token', '123:abc'])
  await call(routes['POST /telegram-detect'], {})
  assert.deepStrictEqual(calls.at(-1), ['sudo', '-n', __filename, 'telegram-detect'])
})

test('the PIN is kept as a hash, set and removed from the page', async () => {
  const stored = makePlugin.hashPin('2468')
  assert.ok(!stored.includes('2468'))
  assert.ok(makePlugin.pinMatches('2468', stored))
  assert.ok(!makePlugin.pinMatches('2469', stored))
  const { plugin, routes } = setup({ maxDays: 14 })
  assert.strictEqual((await call(routes['POST /security'], { pin: '12' })).code, 400)
  assert.strictEqual((await call(routes['POST /security'], { pin: '1357' })).code, 200)
  assert.strictEqual((await call(routes['POST /clone'], {})).code, 403)
  assert.strictEqual((await call(routes['POST /security'], { pin: '' }, { 'x-diskclone-pin': '1357' })).code, 200)
  assert.strictEqual((await call(routes['POST /clone'], {})).code, 200)
  plugin.stop()
})

test('a backup disk missing two looks in a row raises the unplugged warning', async () => {
  const { plugin, messages, calls, dir } = setup({ maxDays: 14 })
  const tick = plugin.ticks.at(-1)
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20))
  await settle()
  // take serial:AAA away
  const lsblkFile = path.join(dir, 'gone')
  fs.writeFileSync(lsblkFile, '1')
  plugin.hideAAA = true
  tick(); await settle()
  const unplugWarnings = () => messages.filter((m) => m.updates[0].values[0].path === 'notifications.backupDiskUnplugged')
  assert.strictEqual(unplugWarnings().length, 0, 'one missing look is not enough')
  tick(); await settle()
  assert.strictEqual(unplugWarnings().at(-1).updates[0].values[0].value.state, 'warn')
  assert.match(unplugWarnings().at(-1).updates[0].values[0].value.message, /Disk 1/)
  assert.ok(calls.some((c) => c[3] === 'unplugged' && c[4] === 'serial:AAA'))
  plugin.hideAAA = false
  tick(); await settle()
  assert.strictEqual(unplugWarnings().at(-1).updates[0].values[0].value.state, 'normal')
  plugin.stop()
})

test('a backup disk that is connected is told to rest, once', async () => {
  const { plugin, calls } = setup({ maxDays: 14 })
  await new Promise((resolve) => setTimeout(resolve, 20))
  plugin.ticks.at(-1)()
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.strictEqual(calls.filter((c) => c[3] === 'rest').length, 1)
  plugin.stop()
})

test('the master password goes to the helper on standard input, is not the PIN, and wrong ones lock for a while', async () => {
  const { plugin, routes, calls } = setup({ pinHash: makePlugin.hashPin('4321') })
  const pin = { 'x-diskclone-pin': '4321' }
  const same = await call(routes['POST /vault'], { do: 'create', password: '4321' }, pin)
  assert.strictEqual(same.code, 400)
  assert.match(same.data.error, /not the PIN/)
  await call(routes['POST /vault'], { do: 'create', password: 'a long master password' }, pin)
  const sent = calls.find((c) => c[0] === 'sudo' && c[3] === 'vault-create')
  assert.ok(sent, 'the helper was asked')
  assert.ok(!sent.join(' ').includes('a long master password'), 'never in the arguments')
  assert.strictEqual(JSON.parse(calls.input).password, 'a long master password')
  assert.deepStrictEqual((await call(routes['POST /vault'], { do: 'check', password: 'right one here' }, pin)).data, { ok: true, by: 'password' })
  assert.strictEqual((await call(routes['POST /vault'], { do: 'nonsense', password: 'x' }, pin)).code, 400)
  for (let i = 0; i < 5; i++) await call(routes['POST /vault'], { do: 'check', password: 'wrong' }, pin)
  assert.strictEqual((await call(routes['POST /vault'], { do: 'check', password: 'right one here' }, pin)).code, 429)
  plugin.stop()
})

test('started from a locked copy, a warning says so on every screen', () => {
  const { plugin, dir, messages } = setup()
  fs.mkdirSync(path.join(dir, 'vault'))
  fs.writeFileSync(path.join(dir, 'vault', 'sealed.json'), JSON.stringify({ sealedAt: '2026-12-18T00:46:00Z', files: ['a', 'b'] }))
  plugin.start({})
  const said = messages.map((m) => m.updates[0].values[0]).filter((v) => v.path === 'notifications.backupCopyLocked')
  assert.strictEqual(said[said.length - 1].value.state, 'warn')
  plugin.stop()
})
