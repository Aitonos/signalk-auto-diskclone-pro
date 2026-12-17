// signalk-disk-clone: a page and alarms for a bootable clone of the computer's
// disk on one or two backup disks. The clone itself is run by systemd through a
// small root helper (helper/), so it carries on while Signal K is stopped for the
// second pass. This side only reads the helper's files and asks it to act.
//
// Copyright 2026 Aitonos. AGPL-3.0-or-later.

const fs = require('fs')
const path = require('path')
const { execFile } = require('child_process')

const ID = 'signalk-disk-clone'
const HELPER = '/usr/local/sbin/signalk-disk-clone-helper'
const HELPER_VERSION = 2
const CONFIG_FILE = '/etc/signalk-disk-clone/config.json'
const STATE_DIR = '/var/lib/signalk-disk-clone'
const NOTIFICATION = 'notifications.diskClone'
const CHECK_MS = 10 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000

const runFile = (file, args, timeout = 30000) => new Promise((resolve) => {
  execFile(file, args, { timeout }, (error, stdout, stderr) => {
    resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout: String(stdout), stderr: String(stderr) })
  })
})

// Same rule as the helper: a disk keeps its serial number when it is prepared again.
const diskId = (d) => {
  const serial = (d.serial || '').trim()
  if (serial) return 'serial:' + serial
  const ptuuid = (d.ptuuid || '').trim()
  return ptuuid ? 'ptuuid:' + ptuuid : null
}

const mounted = (d) => (d.mountpoints || []).some(Boolean) || (d.children || []).some(mounted)

// What the alarm should say, from the helper's files. Pure, so it can be tested.
const assess = ({ config, history, diskState, now, maxDays }) => {
  const disks = (config && config.disks) || []
  if (!disks.length) return { state: 'normal', message: 'No backup disk is set up' }
  const last = (history || [])[0]
  if (last && last.result === 'failed') {
    return { state: 'warn', message: `The last disk clone failed: ${last.reason || 'unknown reason'}` }
  }
  if (!maxDays) return { state: 'normal', message: 'Disk clones are fine' }
  const newest = disks
    .map((d) => (diskState[d.id] || {}).lastOk)
    .filter(Boolean)
    .sort()
    .pop()
  if (!newest) return { state: 'warn', message: 'There is no good disk clone yet' }
  const days = Math.floor((now - Date.parse(newest)) / DAY_MS)
  if (days >= maxDays) return { state: 'warn', message: `The newest good disk clone is ${days} days old` }
  return { state: 'normal', message: 'Disk clones are fine' }
}

module.exports = (app, deps = {}) => {
  const run = deps.run || runFile
  const now = deps.now || Date.now
  const stateDir = deps.stateDir || STATE_DIR
  const configFile = deps.configFile || CONFIG_FILE
  const helper = deps.helper || HELPER
  const every = deps.every || setInterval
  let timer = null
  let lastAlarm = null
  let maxDays = 14

  const readJson = (file, fallback) => {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'))
    } catch (e) {
      return fallback
    }
  }

  const files = () => ({
    config: readJson(configFile, null),
    status: readJson(path.join(stateDir, 'status.json'), {}),
    history: readJson(path.join(stateDir, 'history.json'), []),
    diskState: readJson(path.join(stateDir, 'disks.json'), {})
  })

  const setupCommand = `sudo bash ${path.join(__dirname, 'helper', 'install.sh')}`

  // 'missing': never installed; 'old': an older helper; 'nosudo': no sudo rule; 'ok'
  const setupState = async () => {
    if (!fs.existsSync(helper)) return 'missing'
    const r = await run('sudo', ['-n', helper, 'version'])
    if (r.code !== 0) return 'nosudo'
    return Number(r.stdout.trim()) >= HELPER_VERSION ? 'ok' : 'old'
  }

  const listDisks = async (config) => {
    const root = await run('findmnt', ['-n', '-o', 'SOURCE', '/'])
    const bootDisk = (await run('lsblk', ['-n', '-o', 'PKNAME', root.stdout.trim()])).stdout.trim()
    const out = await run('lsblk', ['-J', '-b', '-o', 'NAME,PATH,SIZE,MODEL,SERIAL,TRAN,TYPE,PTUUID,MOUNTPOINTS'])
    let devices = []
    try {
      devices = JSON.parse(out.stdout).blockdevices || []
    } catch (e) { /* no disks to show */ }
    const backups = new Set(((config && config.disks) || []).map((d) => d.id))
    return devices
      .filter((d) => d.type === 'disk' && d.name !== bootDisk && !/^(loop|ram|zram)/.test(d.name))
      .map((d) => ({
        id: diskId(d),
        path: d.path,
        name: d.name,
        model: (d.model || '').trim(),
        size: d.size,
        tran: d.tran,
        mounted: mounted(d),
        backup: backups.has(diskId(d))
      }))
  }

  const bootUsage = () => {
    try {
      const s = fs.statfsSync('/')
      return { size: s.blocks * s.bsize, used: (s.blocks - s.bfree) * s.bsize }
    } catch (e) {
      return null
    }
  }

  const nextRun = async () => {
    const r = await run('systemctl', ['show', 'signalk-disk-clone.timer', '-p', 'NextElapseUSecRealtime', '--value'])
    const text = r.stdout.trim()
    return text && text !== 'n/a' ? text : null
  }

  const publish = (alarm) => {
    const key = `${alarm.state}|${alarm.message}`
    if (key === lastAlarm) return // a warning sounds once, and again only when it changes
    lastAlarm = key
    app.handleMessage(ID, {
      updates: [{
        values: [{
          path: NOTIFICATION,
          value: {
            state: alarm.state,
            method: alarm.state === 'normal' ? [] : ['visual'],
            message: alarm.message,
            timestamp: new Date(now()).toISOString()
          }
        }]
      }]
    })
  }

  const check = () => {
    const f = files()
    if (!f.config) return
    publish(assess({ config: f.config, history: f.history, diskState: f.diskState, now: now(), maxDays }))
    const last = f.history[0]
    if (app.setPluginStatus) {
      if (f.status.state === 'running') app.setPluginStatus(`Cloning: ${f.status.phase}`)
      else if (last) app.setPluginStatus(`Last clone ${last.endedAt}: ${last.result}${last.reason ? ' (' + last.reason + ')' : ''}`)
      else app.setPluginStatus('No clone yet')
    }
  }

  const helperCall = async (res, args) => {
    const r = await run('sudo', ['-n', helper, ...args], 60000)
    if (r.code !== 0) return res.status(400).json({ error: (r.stderr || r.stdout).trim() || 'The helper refused' })
    setTimeout(check, 2000)
    res.json({ ok: true })
  }

  const plugin = {
    id: ID,
    name: 'Disk Clone',
    description: 'A bootable copy of this computer on one or two backup disks, with a page to follow it'
  }

  plugin.schema = {
    type: 'object',
    properties: {
      maxDays: {
        type: 'number',
        title: 'Warn when the newest good clone is older than (days)',
        description: '0 turns this warning off. A failed clone always warns.',
        minimum: 0,
        default: 14
      }
    }
  }

  // Signal K only lets a logged in administrator reach these routes.
  plugin.registerWithRouter = (router) => {
    router.get('/state', async (req, res) => {
      const f = files()
      const setup = await setupState()
      res.json({
        setup,
        setupCommand,
        config: f.config,
        status: f.status,
        history: f.history.slice(0, 20),
        diskState: f.diskState,
        disks: await listDisks(f.config),
        boot: bootUsage(),
        nextRun: await nextRun(),
        alarm: f.config ? assess({ config: f.config, history: f.history, diskState: f.diskState, now: now(), maxDays }) : null
      })
    })
    router.get('/log', (req, res) => {
      let text = ''
      try {
        text = fs.readFileSync(path.join(stateDir, 'last.log'), 'utf8')
      } catch (e) { /* no clone yet */ }
      res.type('text/plain').send(text.split('\n').slice(-300).join('\n'))
    })
    router.post('/clone', (req, res) => helperCall(res, ['start']))
    router.post('/cancel', (req, res) => helperCall(res, ['cancel']))
    router.post('/prepare', (req, res) => {
      const { id, path: device } = req.body || {}
      if (typeof id !== 'string' || typeof device !== 'string') return res.status(400).json({ error: 'id and path are needed' })
      helperCall(res, ['prepare', id, device])
    })
    router.post('/forget', (req, res) => {
      const { id } = req.body || {}
      if (typeof id !== 'string') return res.status(400).json({ error: 'id is needed' })
      helperCall(res, ['forget', id])
    })
    router.post('/rename', (req, res) => {
      const { id, name } = req.body || {}
      if (typeof id !== 'string' || typeof name !== 'string') return res.status(400).json({ error: 'id and name are needed' })
      helperCall(res, ['rename', id, name])
    })
    router.post('/settings', (req, res) => {
      const body = req.body || {}
      const allowed = {}
      for (const k of ['excludes', 'stopDocker', 'checkAutopilot', 'signalkPort', 'schedule']) {
        if (k in body) allowed[k] = body[k]
      }
      helperCall(res, ['set', JSON.stringify(allowed)])
    })
  }

  plugin.start = (options) => {
    maxDays = Math.max(0, Number(options && options.maxDays) || 0)
    if (!(options && 'maxDays' in options)) maxDays = 14
    lastAlarm = null
    clearInterval(timer)
    timer = every(check, CHECK_MS)
    check()
    setupState().then((s) => {
      if (s !== 'ok' && app.setPluginStatus) app.setPluginStatus(`Setup needed: ${setupCommand}`)
    })
  }

  plugin.stop = () => {
    clearInterval(timer)
    timer = null
  }

  return plugin
}

module.exports.assess = assess
module.exports.diskId = diskId
