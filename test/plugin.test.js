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
const call = (handler, body) => new Promise((resolve) => {
  const res = {
    code: 200,
    status (c) { this.code = c; return this },
    json (data) { resolve({ code: this.code, data }) },
    type () { return this },
    send (data) { resolve({ code: this.code, data }) }
  }
  handler({ body }, res)
})

const setup = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'disk-clone-'))
  const configFile = path.join(dir, 'config.json')
  fs.writeFileSync(configFile, JSON.stringify({ ...config, schedule: { enabled: true, days: ['Sun'], time: '04:30' } }))
  fs.writeFileSync(path.join(dir, 'history.json'), JSON.stringify([{ result: 'ok', endedAt: '2026-12-20T03:42:00+00:00' }]))
  fs.writeFileSync(path.join(dir, 'disks.json'), JSON.stringify({ 'serial:AAA': { lastOk: '2026-12-20T03:42:00+00:00' } }))
  const calls = []
  const lsblk = {
    blockdevices: [
      { name: 'nvme0n1', path: '/dev/nvme0n1', type: 'disk', size: 256e9, serial: 'BOOT', mountpoints: [null], children: [{ mountpoints: ['/'] }] },
      { name: 'sda', path: '/dev/sda', type: 'disk', size: 256e9, model: 'Tech', serial: 'AAA', tran: 'usb', mountpoints: [null] },
      { name: 'sdb', path: '/dev/sdb', type: 'disk', size: 500e9, model: 'Other', serial: 'CCC', tran: 'usb', mountpoints: ['/media/pi/x'] }
    ]
  }
  const run = async (file, args) => {
    calls.push([file, ...args])
    if (file === 'findmnt') return { code: 0, stdout: '/dev/nvme0n1p2\n', stderr: '' }
    if (file === 'lsblk' && args[0] === '-n') return { code: 0, stdout: 'nvme0n1\n', stderr: '' }
    if (file === 'lsblk') return { code: 0, stdout: JSON.stringify(lsblk), stderr: '' }
    if (file === 'systemctl') return { code: 0, stdout: 'Sun 2026-12-27 04:30:00 CET\n', stderr: '' }
    if (file === 'sudo' && args[2] === 'version') return { code: 0, stdout: '2\n', stderr: '' }
    if (file === 'sudo' && args[2] === 'set' && args[3].includes('"time":"4:30"')) return { code: 3, stdout: '', stderr: 'schedule.time must be HH:MM' }
    return { code: 0, stdout: '', stderr: '' }
  }
  const messages = []
  const app = { handleMessage: (id, delta) => messages.push(delta), setPluginStatus () {} }
  const ticks = []
  const every = (fn) => { ticks.push(fn); return null }
  const plugin = makePlugin(app, { run, now: () => NOW, stateDir: dir, configFile, helper: __filename, every })
  plugin.ticks = ticks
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
