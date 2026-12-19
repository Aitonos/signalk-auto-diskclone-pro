// signalk-auto-diskclone-pro: a page and alarms for a bootable clone of the computer's
// disk on one or two backup disks. The clone itself is run by systemd through a
// small root helper (helper/), so it carries on while Signal K is stopped for the
// second pass. This side only reads the helper's files and asks it to act.
//
// Copyright 2026 Aitonos. AGPL-3.0-or-later.

const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { execFile } = require('child_process')

const ID = 'signalk-auto-diskclone-pro'
const HELPER = '/usr/local/sbin/auto-diskclone-helper'
const HELPER_VERSION = 8
const CONFIG_FILE = '/etc/auto-diskclone/config.json'
const STATE_DIR = '/var/lib/auto-diskclone'
const NOTIFICATION = 'notifications.diskClone'
const HEALTH_NOTIFICATION = 'notifications.diskHealth'
const UNPLUG_NOTIFICATION = 'notifications.backupDiskUnplugged'
const LOCKED_NOTIFICATION = 'notifications.backupCopyLocked'
const SPEED_RETEST_MS = 30 * 24 * 60 * 60 * 1000
const CHECK_MS = 60 * 1000 // only reads a few small files
const DAY_MS = 24 * 60 * 60 * 1000
const SMART_RETRY_MS = 6 * 60 * 60 * 1000
const PIN_TRIES = 5
const PIN_LOCK_MS = 5 * 60 * 1000
const SEEN_SAVE_MS = 10 * 60 * 1000
const SEEN_KEEP = 20

// Secrets go in on standard input, never as arguments, which anyone on the computer can read.
const runFile = (file, args, timeout = 30000, input = null) => new Promise((resolve) => {
  const child = execFile(file, args, { timeout }, (error, stdout, stderr) => {
    resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout: String(stdout), stderr: String(stderr) })
  })
  if (!child.stdin) return
  // A command that ends before reading its input must not throw EPIPE into Signal K.
  child.stdin.on('error', () => {})
  if (input == null) child.stdin.end()
  else child.stdin.end(input)
})

// Same rule as the helper: a disk keeps its serial number when it is prepared again.
const diskId = (d) => {
  const serial = (d.serial || '').trim()
  if (serial) return 'serial:' + serial
  const ptuuid = (d.ptuuid || '').trim()
  return ptuuid ? 'ptuuid:' + ptuuid : null
}

// The backup disk this computer runs from, if any: after a swap it runs from one of them.
const systemBackupOf = (config, system) => {
  if (!system) return null
  return ((config && config.disks) || []).find((d) => d.id === system.id ||
    (d.ptuuid && system.ptuuid && d.ptuuid === system.ptuuid)) || null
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

// What an excluded path is on this computer: a folder (with how many folders are
// directly inside it), a file, or nothing.
const describeExclude = (p) => {
  let st
  try { st = fs.lstatSync(p) } catch (e) { return { path: p, kind: e.code === 'ENOENT' ? 'missing' : 'unknown' } }
  if (!st.isDirectory()) return { path: p, kind: 'file' }
  try {
    return { path: p, kind: 'folder', folders: fs.readdirSync(p, { withFileTypes: true }).filter((e) => e.isDirectory()).length }
  } catch (e) {
    return { path: p, kind: 'folder', folders: null }
  }
}

// One line per disk this computer has ever copied to, from the append-only record.
// Same rules as ledger_disks() in the helper.
const ledgerDisks = (entries) => {
  const out = new Map()
  for (const e of entries || []) {
    if (!e || !e.id) continue
    if (!out.has(e.id)) out.set(e.id, { id: e.id, names: [], firstSeen: e.at, lastCopy: null, copies: 0, active: true, removedAt: null })
    const d = out.get(e.id)
    for (const k of ['serial', 'model', 'size', 'code']) if (e[k]) d[k] = e[k]
    if (e.name && !d.names.includes(e.name)) d.names.push(e.name)
    if (e.event === 'copy') { d.lastCopy = e.at; d.copies++ }
    if (e.event === 'added') { d.active = true; d.removedAt = null }
    if (e.event === 'removed') { d.active = false; d.removedAt = e.at }
  }
  return [...out.values()]
}

// The health warning, from the helper's SMART readings. Pure, so it can be tested.
const assessHealth = ({ smart, config }) => {
  const problems = []
  const system = smart && smart.system
  if (system && (system.problems || []).length) problems.push(`this computer's disk: ${system.problems.join(', ')}`)
  for (const d of (config && config.disks) || []) {
    const s = smart && smart.disks && smart.disks[d.id]
    if (s && (s.problems || []).length) problems.push(`${d.name}: ${s.problems.join(', ')}`)
  }
  if (!problems.length) return { state: 'normal', message: 'The disks are healthy' }
  return { state: 'warn', message: `Disk health: ${problems.join('; ')}` }
}

// The PIN is kept as a salted scrypt hash in the plugin settings, never as text.
const hashPin = (pin, salt = crypto.randomBytes(16).toString('hex')) =>
  `scrypt$${salt}$${crypto.scryptSync(String(pin), salt, 32).toString('hex')}`
const pinMatches = (pin, stored) => {
  const [kind, salt] = String(stored || '').split('$')
  return kind === 'scrypt' && Boolean(salt) && sameText(hashPin(pin, salt), stored)
}

const sameText = (a, b) => {
  const ha = crypto.createHash('sha256').update(String(a)).digest()
  const hb = crypto.createHash('sha256').update(String(b)).digest()
  return crypto.timingSafeEqual(ha, hb)
}

module.exports = (app, deps = {}) => {
  const run = deps.run || runFile
  const now = deps.now || Date.now
  const stateDir = deps.stateDir || STATE_DIR
  const configFile = deps.configFile || CONFIG_FILE
  const helper = deps.helper || HELPER
  const every = deps.every || setInterval
  // Signal K gives the plugin its own folder only after creating it, so ask late.
  const dataDir = () => deps.dataDir || (app.getDataDirPath ? app.getDataDirPath() : null)
  const seenFile = () => (dataDir() ? path.join(dataDir(), 'seen.json') : null)
  let timer = null
  const lastSent = {}
  let maxDays = 14
  let pinHash = ''
  let options = {}
  let warnUnplugged = true
  // Backup disks connected at the last look, and those missing once (a USB disk can
  // drop for a moment; it counts as unplugged when it is still missing a minute later).
  let backupsHere = null
  const missingOnce = new Set()
  const unplugged = new Map()
  const testedNow = new Set()
  let rested = new Set()
  let pinFails = 0
  let pinLockedUntil = 0
  let vaultFails = 0
  let vaultLockedUntil = 0
  let smartBusy = false
  let smartTried = 0
  let seen = null
  let seenSavedAt = 0
  let seenKeys = ''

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
    diskState: readJson(path.join(stateDir, 'disks.json'), {}),
    smart: readJson(path.join(stateDir, 'smart.json'), null),
    telegram: readJson(path.join(stateDir, 'telegram.json'), null)
  })

  const readLedger = () => {
    let text = ''
    try {
      text = fs.readFileSync(path.join(stateDir, 'ledger.jsonl'), 'utf8')
    } catch (e) { return [] }
    const out = []
    for (const line of text.split('\n')) {
      try { if (line.trim()) out.push(JSON.parse(line)) } catch (e) { /* skip a broken line */ }
    }
    return out
  }

  const setupCommand = `sudo bash ${path.join(__dirname, 'helper', 'install.sh')}`

  // 'missing': never installed; 'old': an older helper; 'nosudo': no sudo rule; 'ok'
  const setupState = async () => {
    if (!fs.existsSync(helper)) return 'missing'
    const r = await run('sudo', ['-n', helper, 'version'])
    if (r.code !== 0) return 'nosudo'
    return Number(r.stdout.trim()) >= HELPER_VERSION ? 'ok' : 'old'
  }

  let bootDisk = null
  // The disk this computer runs from, and the other disks connected now.
  const scanDisks = async (config) => {
    if (!bootDisk) {
      const root = await run('findmnt', ['-n', '-o', 'SOURCE', '/'])
      bootDisk = (await run('lsblk', ['-n', '-o', 'PKNAME', root.stdout.trim()])).stdout.trim() || null
    }
    const out = await run('lsblk', ['-J', '-b', '-o', 'NAME,PATH,SIZE,MODEL,SERIAL,TRAN,TYPE,PTUUID,MOUNTPOINTS'])
    let devices = []
    try {
      devices = JSON.parse(out.stdout).blockdevices || []
    } catch (e) { /* no disks to show */ }
    const backups = new Set(((config && config.disks) || []).map((d) => d.id))
    const describe = (d) => ({
      id: diskId(d),
      path: d.path,
      name: d.name,
      model: (d.model || '').trim(),
      serial: (d.serial || '').trim(),
      ptuuid: (d.ptuuid || '').trim(),
      size: d.size,
      tran: d.tran,
      mounted: mounted(d),
      backup: backups.has(diskId(d))
    })
    const disks = devices.filter((d) => d.type === 'disk' && !/^(loop|ram|zram)/.test(d.name))
    const system = disks.find((d) => d.name === bootDisk)
    return { system: system ? describe(system) : null, others: disks.filter((d) => d !== system).map(describe) }
  }

  // When each disk was last seen connected, kept in the plugin's own folder.
  const noteSeen = (others) => {
    if (!seen) seen = (seenFile() && readJson(seenFile(), {})) || {}
    const t = new Date(now()).toISOString()
    for (const d of others) {
      if (!d.id) continue
      seen[d.id] = { id: d.id, model: d.model, serial: d.serial, size: d.size, lastSeen: t }
    }
    const keys = others.map((d) => d.id).filter(Boolean).sort().join(',')
    if (!seenFile() || (keys === seenKeys && now() - seenSavedAt < SEEN_SAVE_MS)) return
    const kept = Object.values(seen).sort((a, b) => (b.lastSeen > a.lastSeen ? 1 : -1)).slice(0, SEEN_KEEP)
    seen = Object.fromEntries(kept.map((d) => [d.id, d]))
    try {
      fs.mkdirSync(dataDir(), { recursive: true })
      fs.writeFileSync(seenFile(), JSON.stringify(seen))
      seenKeys = keys
      seenSavedAt = now()
    } catch (e) { /* only a convenience */ }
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
    const r = await run('systemctl', ['show', 'auto-diskclone.timer', '-p', 'NextElapseUSecRealtime', '--value'])
    const text = r.stdout.trim()
    return text && text !== 'n/a' ? text : null
  }

  const publish = (alarm, where = NOTIFICATION) => {
    const key = `${alarm.state}|${alarm.message}`
    if (key === lastSent[where]) return // a warning sounds once, and again only when it changes
    lastSent[where] = key
    app.handleMessage(ID, {
      updates: [{
        values: [{
          path: where,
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

  const watchBackups = (config, others) => {
    const backups = (config && config.disks) || []
    const here = new Set(others.map((d) => d.id))
    if (backupsHere) {
      for (const d of backups) {
        if (here.has(d.id)) {
          missingOnce.delete(d.id)
          if (unplugged.delete(d.id)) publishUnplugged()
        } else if (missingOnce.has(d.id)) {
          missingOnce.delete(d.id)
          if (warnUnplugged) {
            unplugged.set(d.id, { id: d.id, name: d.name, model: d.model, serial: d.serial, at: new Date(now()).toISOString() })
            publishUnplugged()
            run('sudo', ['-n', helper, 'unplugged', d.id], 60000)
          }
        } else if (backupsHere.has(d.id)) {
          missingOnce.add(d.id)
        }
      }
    }
    // Backup disks just connected are told to rest between copies.
    const connectedBackups = backups.filter((d) => here.has(d.id)).map((d) => d.id)
    if (connectedBackups.some((id) => !rested.has(id))) run('sudo', ['-n', helper, 'rest'], 30000)
    rested = new Set(connectedBackups)
    // backupsHere keeps a disk until it has been missing twice in a row
    backupsHere = new Set(backups.filter((d) => here.has(d.id) || missingOnce.has(d.id)).map((d) => d.id))
    // A disk connected for the first time in a month gets a quick read test.
    const speed = readJson(path.join(stateDir, 'speed.json'), {})
    for (const d of others) {
      if (!d.id || d.mounted || testedNow.has(d.id)) continue
      const last = speed[d.id] && Date.parse(speed[d.id].at)
      if (last && now() - last < SPEED_RETEST_MS) continue
      testedNow.add(d.id)
      run('sudo', ['-n', helper, 'speedtest', d.id], 400000)
    }
  }

  const publishUnplugged = () => {
    const gone = [...unplugged.values()]
    const label = (d) => `${d.name} (${[d.model, d.serial ? 'serial ' + d.serial : ''].filter(Boolean).join(', ')})`
    publish(gone.length
      ? { state: 'warn', message: `Backup disk ${gone.map(label).join(' and ')} was unplugged. If it wasn't you, find out who.` }
      : { state: 'normal', message: 'The backup disks are where they were' }, UNPLUG_NOTIFICATION)
  }

  const check = () => {
    const f = files()
    scanDisks(f.config).then((d) => { noteSeen(d.others); watchBackups(f.config, d.others) }).catch(() => {})
    if (!f.config) return
    publish(assess({ config: f.config, history: f.history, diskState: f.diskState, now: now(), maxDays }))
    if (f.smart) publish(assessHealth({ smart: f.smart, config: f.config }), HEALTH_NOTIFICATION)
    // Started from a copy whose passwords are still in its vault: said on every screen.
    const locked = lockedCopy()
    if (locked && !locked.restoringAt) {
      publish({ state: 'warn', message: 'This computer runs from a backup copy and its passwords are locked. Open Auto Diskclone Pro to unlock them.' }, LOCKED_NOTIFICATION)
    } else if (lastSent[LOCKED_NOTIFICATION]) {
      publish({ state: 'normal', message: 'The passwords are back' }, LOCKED_NOTIFICATION)
    }
    const smartAge = f.smart && f.smart.at ? now() - Date.parse(f.smart.at) : Infinity
    if (!(smartAge < DAY_MS) && !smartBusy && f.status.state !== 'running' && now() - smartTried > SMART_RETRY_MS) {
      refreshSmart()
    }
    const last = f.history[0]
    if (app.setPluginStatus) {
      if (locked && !locked.restoringAt) app.setPluginStatus('Running from a backup copy with its passwords locked: open Auto Diskclone Pro to unlock them')
      else if (f.status.state === 'running') app.setPluginStatus(`Cloning: ${f.status.phase}`)
      else if (last) app.setPluginStatus(`Last clone ${last.endedAt}: ${last.result}${last.reason ? ' (' + last.reason + ')' : ''}`)
      else app.setPluginStatus('No clone yet')
    }
  }

  // Reads the disks' SMART values once a day; a busy USB disk can take a while.
  const refreshSmart = async () => {
    smartBusy = true
    smartTried = now()
    try {
      return await run('sudo', ['-n', helper, 'smart'], 180000)
    } finally {
      smartBusy = false
    }
  }

  // The optional PIN: asked for every action, never for looking.
  const pinOk = (req, res) => {
    if (!pinHash) return true
    if (now() < pinLockedUntil) {
      res.status(429).json({ error: 'Too many wrong PINs. Try again in a few minutes.', pin: true })
      return false
    }
    const given = req.headers && req.headers['x-diskclone-pin']
    if (typeof given === 'string' && pinMatches(given, pinHash)) {
      pinFails = 0
      return true
    }
    if (given) pinFails++
    if (pinFails >= PIN_TRIES) {
      pinFails = 0
      pinLockedUntil = now() + PIN_LOCK_MS
    }
    res.status(403).json({ error: given ? 'Wrong PIN' : 'This needs the PIN', pin: true })
    return false
  }

  const helperCall = async (res, args, timeout = 60000) => {
    const r = await run('sudo', ['-n', helper, ...args], timeout)
    if (r.code !== 0) return res.status(400).json({ error: (r.stderr || r.stdout).trim() || 'The helper refused' })
    setTimeout(check, 2000)
    res.json({ ok: true })
  }

  const plugin = {
    id: ID,
    name: 'Auto Diskclone Pro',
    description: 'Your boat computer, cloned and ready to swap in: automatic bootable backups, checked after every copy'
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
      },
      warnUnplugged: {
        type: 'boolean',
        title: 'Warn when a backup disk is unplugged',
        default: true
      },
      resetPin: {
        type: 'boolean',
        title: 'Forgot the PIN? Tick this and save to remove it',
        description: 'The PIN is set on the Auto Diskclone Pro page, under Security.',
        default: false
      },
      pinHash: { type: 'string', default: '' }
    }
  }

  plugin.uiSchema = { pinHash: { 'ui:widget': 'hidden' } }

  const saveOptions = (changes) => new Promise((resolve, reject) => {
    options = { ...options, ...changes }
    if (!app.savePluginOptions) return resolve()
    app.savePluginOptions(options, (err) => (err ? reject(err) : resolve()))
  })

  // Signal K only lets a logged in administrator reach these routes.
  // On a copy whose passwords are still in its vault: what the page needs to unlock it.
  const lockedCopy = () => {
    const info = readJson(path.join(stateDir, 'vault', 'sealed.json'), null)
    if (!info || (info.unlockedAt && !info.restoringAt)) return null
    return { sealedAt: info.sealedAt, files: (info.files || []).length, restoringAt: info.restoringAt || null, problem: info.restoreProblem || null }
  }

  plugin.registerWithRouter = (router) => {
    router.get('/state', async (req, res) => {
      const f = files()
      const setup = await setupState()
      const ledger = ledgerDisks(readLedger())
      const scan = await scanDisks(f.config)
      noteSeen(scan.others)
      const usedBefore = (d) => {
        const known = ledger.find((l) => l.id === d.id)
        return known ? { ...d, usedBefore: known.names, lastCopy: known.lastCopy } : d
      }
      const disks = scan.others.map(usedBefore)
      const here = new Set(disks.map((d) => d.id))
      const backupIds = new Set(((f.config && f.config.disks) || []).map((d) => d.id))
      const systemId = scan.system && scan.system.id
      const before = Object.values(seen || {})
        .filter((d) => !here.has(d.id) && !backupIds.has(d.id) && d.id !== systemId)
        .map(usedBefore)
      // A copy carries a note of where it was made; if this computer runs from that
      // very disk, it runs from a backup copy.
      // A backup disk keeps its partition table id when it leaves its USB case for the
      // computer's own slot, where the case's serial number no longer shows.
      const systemBackup = systemBackupOf(f.config, scan.system)
      const originNote = readJson(path.join(stateDir, 'origin.json'), null)
      const origin = originNote && originNote.to && systemId &&
        (originNote.to.id === systemId || (systemBackup && originNote.to.id === systemBackup.id) ||
          (originNote.to.ptuuid && originNote.to.ptuuid === scan.system.ptuuid))
        ? originNote : null
      res.json({
        setup,
        setupCommand,
        config: f.config,
        status: f.status,
        history: f.history.slice(0, 20),
        diskState: f.diskState,
        disks,
        before,
        lastSeen: Object.fromEntries(Object.values(seen || {}).map((d) => [d.id, d.lastSeen])),
        system: scan.system,
        systemBackupId: systemBackup ? systemBackup.id : null,
        origin,
        boot: bootUsage(),
        nextRun: await nextRun(),
        alarm: f.config ? assess({ config: f.config, history: f.history, diskState: f.diskState, now: now(), maxDays }) : null,
        health: f.smart ? assessHealth({ smart: f.smart, config: f.config }) : null,
        excludes: ((f.config && f.config.excludes) || []).map((p) => describeExclude(p)),
        smart: f.smart,
        smartBusy,
        ledger,
        telegram: f.telegram,
        pinRequired: Boolean(pinHash),
        warnUnplugged,
        unplugged: [...unplugged.values()],
        speed: readJson(path.join(stateDir, 'speed.json'), {}),
        vault: readJson(path.join(stateDir, 'master.json'), null),
        locked: lockedCopy()
      })
    })
    router.get('/log', (req, res) => {
      let text = ''
      try {
        text = fs.readFileSync(path.join(stateDir, 'last.log'), 'utf8')
      } catch (e) { /* no clone yet */ }
      res.type('text/plain').send(text.split('\n').slice(-300).join('\n'))
    })
    // Every action needs the PIN when one is set.
    const action = (p, handler) => router.post(p, (req, res) => { if (pinOk(req, res)) handler(req, res) })
    action('/clone', (req, res) => helperCall(res, ['start']))
    action('/cancel', (req, res) => helperCall(res, ['cancel']))
    action('/prepare', (req, res) => {
      const { id, path: device } = req.body || {}
      if (typeof id !== 'string' || typeof device !== 'string') return res.status(400).json({ error: 'id and path are needed' })
      helperCall(res, ['prepare', id, device])
    })
    action('/forget', (req, res) => {
      const { id } = req.body || {}
      if (typeof id !== 'string') return res.status(400).json({ error: 'id is needed' })
      helperCall(res, ['forget', id])
    })
    action('/rename', (req, res) => {
      const { id, name } = req.body || {}
      if (typeof id !== 'string' || typeof name !== 'string') return res.status(400).json({ error: 'id and name are needed' })
      helperCall(res, ['rename', id, name])
    })
    action('/settings', (req, res) => {
      const body = req.body || {}
      const allowed = {}
      for (const k of ['excludes', 'stopDocker', 'checkAutopilot', 'signalkPort', 'schedule', 'restDisks', 'vaultExtra']) {
        if (k in body) allowed[k] = body[k]
      }
      if ('restDisks' in allowed) rested = new Set() // applied again at the next look
      helperCall(res, ['set', JSON.stringify(allowed)])
    })
    action('/telegram', (req, res) => {
      const body = req.body || {}
      const allowed = {}
      for (const k of ['source', 'notifier', 'botToken', 'chatId', 'eachCopy', 'monthly']) {
        if (k in body) allowed[k] = body[k]
      }
      helperCall(res, ['telegram-set', JSON.stringify(allowed)])
    })
    action('/telegram-test', (req, res) => helperCall(res, ['telegram-test']))
    action('/speedtest', (req, res) => {
      const { id } = req.body || {}
      if (typeof id !== 'string') return res.status(400).json({ error: 'id is needed' })
      helperAnswer(res, ['speedtest', id], 400000)
    })
    action('/unplug-ok', (req, res) => {
      unplugged.clear()
      publishUnplugged()
      res.json({ ok: true })
    })
    action('/security', async (req, res) => {
      const body = req.body || {}
      const changes = {}
      if ('pin' in body) {
        const pin = String(body.pin || '').trim()
        if (pin && !/^\S{4,32}$/.test(pin)) return res.status(400).json({ error: 'A PIN has 4 to 32 characters, without spaces' })
        changes.pinHash = pin ? hashPin(pin) : ''
      }
      if ('warnUnplugged' in body) changes.warnUnplugged = body.warnUnplugged === true
      try {
        await saveOptions(changes)
      } catch (e) {
        return res.status(500).json({ error: 'Could not save: ' + e.message })
      }
      if ('pinHash' in changes) pinHash = changes.pinHash
      if ('warnUnplugged' in changes) warnUnplugged = changes.warnUnplugged
      res.json({ ok: true })
    })
    // The guided Telegram setup: these answer with what the helper printed.
    const helperAnswer = async (res, args, timeout) => {
      const r = await run('sudo', ['-n', helper, ...args], timeout)
      if (r.code !== 0) return res.status(400).json({ error: (r.stderr || r.stdout).trim() || 'The helper refused' })
      try {
        res.json(JSON.parse(r.stdout))
      } catch (e) {
        res.json({ ok: true })
      }
    }
    action('/telegram-token', (req, res) => {
      const { token } = req.body || {}
      if (typeof token !== 'string') return res.status(400).json({ error: 'token is needed' })
      helperAnswer(res, ['telegram-token', token.trim()], 30000)
    })
    // The master password. Wrong ones count like wrong PINs: five, then five minutes' wait.
    action('/vault', async (req, res) => {
      const { do: what, password, current } = req.body || {}
      const commands = { create: 'vault-create', change: 'vault-change', check: 'vault-check', off: 'vault-off', unlock: 'vault-unlock' }
      if (!commands[what] || typeof password !== 'string') return res.status(400).json({ error: 'What to do and a password are needed' })
      if (now() < vaultLockedUntil) return res.status(429).json({ error: 'Too many wrong passwords. Try again in a few minutes.' })
      if ((what === 'create' || what === 'change') && pinHash && pinMatches(password, pinHash)) {
        return res.status(400).json({ error: 'Choose a master password that is not the PIN. The PIN is short and typed often; this one guards every copy.' })
      }
      const r = await run('sudo', ['-n', helper, commands[what]], 60000, JSON.stringify({ password, current: typeof current === 'string' ? current : '' }))
      const message = (r.stderr || r.stdout).trim()
      if (r.code !== 0) {
        if (/neither the master password/.test(message) && ++vaultFails >= PIN_TRIES) {
          vaultFails = 0
          vaultLockedUntil = now() + PIN_LOCK_MS
        }
        return res.status(400).json({ error: message || 'The helper refused' })
      }
      vaultFails = 0
      let answer = { ok: true }
      try { answer = JSON.parse(r.stdout) } catch (e) { /* nothing printed */ }
      res.json(answer)
    })
    action('/telegram-detect', (req, res) => helperAnswer(res, ['telegram-detect'], 45000))
    router.get('/sizes', (req, res) => {
      const folder = String((req.query && req.query.path) || '/')
      if (!/^\/[A-Za-z0-9_.\-/ ]{0,200}$/.test(folder)) return res.status(400).json({ error: 'Not a folder' })
      helperAnswer(res, ['sizes', folder], 200000)
    })
    action('/smart', async (req, res) => {
      if (smartBusy) return res.status(409).json({ error: 'The disks are being read already' })
      const r = await refreshSmart()
      if (r.code !== 0) return res.status(400).json({ error: (r.stderr || r.stdout).trim() || 'The helper refused' })
      check()
      res.json({ ok: true })
    })
  }

  plugin.start = (opts) => {
    options = { ...(opts || {}) }
    maxDays = 'maxDays' in options ? Math.max(0, Number(options.maxDays) || 0) : 14
    pinHash = String(options.pinHash || '')
    warnUnplugged = options.warnUnplugged !== false
    if (options.resetPin) {
      pinHash = ''
      saveOptions({ pinHash: '', resetPin: false }).catch(() => {})
    }
    backupsHere = null
    rested = new Set()
    missingOnce.clear()
    pinFails = 0
    pinLockedUntil = 0
    for (const k of Object.keys(lastSent)) delete lastSent[k]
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
module.exports.assessHealth = assessHealth
module.exports.ledgerDisks = ledgerDisks
module.exports.diskId = diskId
module.exports.systemBackupOf = systemBackupOf
module.exports.describeExclude = describeExclude
module.exports.hashPin = hashPin
module.exports.pinMatches = pinMatches
