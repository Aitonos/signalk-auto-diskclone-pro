// Auto Diskclone Pro page. Plain script, no build step.
(() => {
  const API = '/plugins/signalk-auto-diskclone-pro'
  const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
  const STEPS = [
    ['checking', 'Checking the disk and the autopilot'],
    ['pass1', 'Copying, with Signal K working'],
    ['stopping', 'Stopping Signal K for a moment'],
    ['pass2', 'Copying the last changes'],
    ['starting', 'Starting Signal K again'],
    ['finishing', 'Checking the copy']
  ]
  const $ = (id) => document.getElementById(id)
  let state = null
  let wasRunning = false
  // The newest history entry when a copy was asked for, to tell its result once it is in.
  let awaitingAfter = null
  let preparing = null
  const dirty = { schedule: false, options: false, telegram: false, security: false, vaultExtra: false }
  const PIN_KEY = 'auto-diskclone-pin'

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const size = (b) => {
    if (!b && b !== 0) return '–'
    const units = ['B', 'KB', 'MB', 'GB', 'TB']
    let i = 0
    while (b >= 1000 && i < units.length - 1) { b /= 1000; i++ }
    return `${b.toFixed(b < 10 && i > 0 ? 1 : 0)} ${units[i]}`
  }
  const when = (iso) => {
    if (!iso) return '–'
    const d = new Date(iso)
    return d.toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
  }
  const ago = (iso) => {
    if (!iso) return ''
    const days = Math.floor((Date.now() - Date.parse(iso)) / 86400000)
    return days <= 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`
  }
  const duration = (from, to) => {
    if (!from || !to) return '–'
    const s = Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 1000))
    const h = Math.floor(s / 3600)
    const m = Math.floor((s % 3600) / 60)
    return h ? `${h} h ${m} min` : m ? `${m} min ${s % 60} s` : `${s} s`
  }

  // Every disk is shown the same way: our name, then the hardware's name, serial number and size.
  const serialOf = (d) => (d && (d.serial || (d.id && d.id.startsWith('serial:') ? d.id.slice(7) : ''))) || ''
  const hardware = (d, shown) => [d.model === shown ? '' : d.model, serialOf(d) ? 'serial ' + serialOf(d) : '',
    d.size ? size(d.size) : ''].filter(Boolean).join(' · ')
  // A backup disk's code is what is written on it: shown as a little tag.
  const tag = (code) => `<span class="code">🏷 ${esc(code)}</span>`
  const label = (d, name) => {
    if (!d) return '–'
    const shown = name || d.name || d.model || 'disk'
    const named = d.code && shown === d.code ? tag(d.code) : `<b>${esc(shown)}</b>${d.code ? ' ' + tag(d.code) : ''}`
    return `${named} <span class="hint">${esc(hardware(d, shown))}</span>`
  }
  // The code a new backup disk will get: the same rule as the helper.
  function nextCode () {
    const codes = [...(state.ledger || []), ...((state.config && state.config.disks) || [])].map((d) => d.code)
    const numbers = codes.map((c) => /^(\d{2,})-\d{4}$/.exec(c || '')).filter(Boolean).map((m) => Number(m[1]))
    return `${String(Math.max(0, ...numbers) + 1).padStart(2, '0')}-${new Date().getFullYear()}`
  }
  const labelReminder = (d) => d.code
    ? `<span class="hint">Make sure it carries a label reading ${tag(d.code)}, so you can tell it apart the day you need it.</span>`
    : ''
  const backupName = (id) => ((state.config && state.config.disks) || []).find((d) => d.id === id)

  // The disk the next copy goes to: the same rule as the helper.
  function nextDisk () {
    const here = new Set(state.disks.map((d) => d.id))
    const ready = ((state.config && state.config.disks) || []).filter((d) => here.has(d.id))
    ready.sort((a, b) => ((state.diskState[a.id] || {}).lastOk || '').localeCompare((state.diskState[b.id] || {}).lastOk || ''))
    return ready[0] || null
  }

  async function call (path, body) {
    const headers = body === undefined ? {} : { 'Content-Type': 'application/json' }
    const pin = sessionStorage.getItem(PIN_KEY)
    if (body !== undefined && pin) headers['X-Diskclone-Pin'] = pin
    const res = await fetch(API + path, {
      method: body === undefined ? 'GET' : 'POST',
      credentials: 'same-origin',
      headers,
      body: body === undefined ? undefined : JSON.stringify(body)
    })
    const data = res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text()
    if (data && data.pin) throw Object.assign(new Error(data.error), { pin: true, status: res.status })
    if (res.status === 401 || res.status === 403) throw Object.assign(new Error('login'), { login: true })
    if (!res.ok) throw new Error((data && data.error) || `HTTP ${res.status}`)
    return data
  }

  function banner (text, html) {
    const b = $('banner')
    b.hidden = !text
    if (html) b.innerHTML = text; else b.textContent = text || ''
  }

  function renderBadge () {
    const badge = $('badge')
    const s = state.status || {}
    if (s.state === 'running') { badge.className = 'badge run'; badge.textContent = 'Backing up'; return }
    const alarm = state.alarm
    if (!state.config || !(state.config.disks || []).length) { badge.className = 'badge'; badge.textContent = 'No backup disk'; return }
    if (alarm && alarm.state !== 'normal') {
      badge.className = (state.history[0] || {}).result === 'failed' ? 'badge bad' : 'badge warn'
      badge.textContent = (state.history[0] || {}).result === 'failed' ? 'Last backup failed' : 'Backup overdue'
      return
    }
    badge.className = 'badge ok'
    badge.textContent = 'Your backup is up to date'
  }

  function renderSetup () {
    const why = {
      missing: 'The helper that makes the clones is not installed on this computer yet.',
      nosudo: 'The helper is installed, but Signal K may not run it. Run the setup again as the user Signal K runs as.',
      old: 'This version of the plugin needs a newer helper.'
    }[state.setup]
    $('setup').hidden = state.setup === 'ok'
    $('setupWhy').textContent = why || ''
    $('setupCommand').textContent = state.setupCommand
    for (const id of ['cloneNow', 'saveSchedule', 'saveOptions', 'saveTelegram', 'testTelegram',
      'chooseFolders', 'tgCheckToken', 'tgDetect', 'setPin', 'removePin', 'vaultCreate', 'vaultTest',
      'vaultOff', 'vaultChange', 'saveVaultExtra', 'unlock']) {
      $(id).disabled = state.setup !== 'ok'
    }
  }

  // Re-drawing a part keeps the ⓘ boxes that were open in it open.
  function draw (el, html) {
    const open = new Set([...el.querySelectorAll('details[data-key][open]')].map((d) => d.dataset.key))
    el.innerHTML = html
    for (const d of el.querySelectorAll('details[data-key]')) if (open.has(d.dataset.key)) d.open = true
  }
  const info = (key, title, body) => `<details class="info" data-key="${esc(key)}"><summary>${title}</summary><div class="infobody">${body}</div></details>`

  function smartLine (s) {
    if (!s) return 'health not read yet'
    if (!s.available) return esc(s.note || 'no health readings')
    const parts = s.problems && s.problems.length
      ? [`<span class="warning">problems: ${esc(s.problems.join(', '))}</span>`]
      : ['<span class="result-ok">healthy</span>']
    if (s.percentUsed != null) parts.push(`${esc(s.percentUsed)}% worn`)
    if (s.temperature != null) parts.push(`${esc(s.temperature)} °C`)
    return parts.join(' · ')
  }

  function smartDetails (s) {
    if (!s || !s.available) return `<p>${smartLine(s)}</p>`
    const rows = [
      ['Health', s.passed === false ? '<span class="warning">the disk reports that it is failing</span>' : s.passed ? 'passed' : '–'],
      ['Wear', s.percentUsed != null ? `${esc(s.percentUsed)}% of its rated life used` : null],
      ['Spare blocks left', s.availableSpare != null ? `${esc(s.availableSpare)}%` : null],
      ['Media errors', s.mediaErrors != null ? esc(s.mediaErrors) : null],
      ['Reallocated sectors', s.reallocated != null ? esc(s.reallocated) : null],
      ['Sectors waiting', s.pending != null ? esc(s.pending) : null],
      ['Uncorrectable sectors', s.uncorrectable != null ? esc(s.uncorrectable) : null],
      ['Temperature', s.temperature != null ? `${esc(s.temperature)} °C` : null],
      ['Switched on', s.powerOnHours != null ? `${esc(s.powerOnHours)} hours` : null]
    ].filter(([, v]) => v != null)
    return `<dl class="facts small">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>`
  }

  function bar (used, total) {
    const pct = Math.round(used / total * 100)
    return `<div class="bar${pct > 85 ? ' warn' : ''}"><span style="width:${pct}%"></span></div>`
  }

  // What the last check of a backup disk's copy found.
  function checkLine (st) {
    if (!st.checkedAt) return ''
    const fsck = { clean: 'file system clean', corrected: 'file system had small faults, now fixed', errors: '<span class="warning">file system has errors</span>', 'not checked': 'file system not checked' }[st.fsck] || ''
    const boot = st.bootOk === true ? 'starts on its own' : st.bootOk === false ? '<span class="warning">might not start: its start-up files point at another disk</span>' : ''
    const vault = st.vault === 'locked' ? `passwords locked in its vault (${esc(st.vaultFiles)} ${st.vaultFiles === 1 ? 'file' : 'files'})`
      : st.vault === 'failed' ? '<span class="warning">its passwords could not be locked, so they were left out of it</span>' : ''
    const trim = st.trim === 'done' ? 'free space wiped' : st.trim === 'failed' ? '<span class="warning">free space could not be wiped</span>' : ''
    return `<p>Check of the last copy: ${[fsck, boot, vault, trim].filter(Boolean).join(' · ')}</p>` +
      (st.vault === 'locked' && st.trim === 'not supported' ? '<p class="hint">This disk cannot wipe its free space (no TRIM through its USB case), so files deleted from it, passwords from before the master password included, may still be found there with recovery tools.</p>' : '')
  }

  function speedLine (id) {
    const r = (state.speed || {})[id]
    if (!r) return '<span class="hint">Speed not tested yet.</span>'
    const usb = r.usb ? (r.usb >= 5000 ? `USB 3 (${r.usb / 1000} Gbit/s)` : `<span class="warning">USB 2 (${r.usb} Mbit/s)</span>`) : ''
    const verdict = { good: '<span class="result-ok">good for backups</span>', slow: '<span class="warning">slow</span>', unsuitable: '<span class="result-failed">not suitable for backups</span>' }[r.verdict] || ''
    const parts = [usb, r.read != null ? `reads ${esc(Math.round(r.read))} MB/s` : '', r.write != null ? `writes ${esc(Math.round(r.write))} MB/s` : '', verdict].filter(Boolean)
    return `Speed test ${esc(ago(r.at))}: ${parts.join(' · ')}${(r.notes || []).length ? '<br><span class="hint">' + r.notes.map(esc).join('; ') + '.</span>' : ''}`
  }

  function renderNow () {
    const s = state.status || {}
    const running = s.state === 'running'
    $('idle').hidden = running
    $('running').hidden = !running
    const smart = state.smart || {}
    const sys = state.system
    const origin = state.origin
    const boot = state.boot
    draw($('systemDisk'), sys
      ? `${label(sys, sys.model)}${origin ? ' <span class="sticker">Origin: backup copy</span>' : ''}` +
        (origin ? `<br><span class="hint">This disk is a backup copy made ${esc(when(origin.copiedAt))}${origin.from && origin.from.model ? ' from ' + esc(origin.from.model) + (origin.from.serial ? ' (serial ' + esc(origin.from.serial) + ')' : '') : ''}${origin.to && origin.to.name ? ', where it was called ' + esc(origin.to.name) : ''}.</span>` : '') +
        `<br>${smartLine(smart.system)}${boot ? ` · ${esc(size(boot.used))} used of ${esc(size(boot.size))}` : ''}` +
        info('sys', 'Health and space', smartDetails(smart.system) +
          (boot ? `<p>${esc(size(boot.used))} used of ${esc(size(boot.size))}</p>${bar(boot.used, boot.size)}` : '') +
          `<p class="hint">${state.smartBusy ? 'Reading the disks…' : smart.at ? 'Health read ' + esc(when(smart.at)) + '.' : ''}</p>` +
          `<button class="secondary" data-action="smart" ${state.smartBusy || state.setup !== 'ok' ? 'disabled' : ''}>Read the disks again</button>`)
      : '–')

    const config = state.config || { disks: [] }
    const backups = config.disks || []
    const connected = new Set(state.disks.map((d) => d.id))
    const busy = running && (s.disk || {}).id
    $('backupsTitle').textContent = backups.length > 1 ? 'Backs up to, in turns' : 'Backs up to'
    draw($('backupDisks'), backups.map((d) => {
      const st = state.diskState[d.id] || {}
      const seenAt = (state.lastSeen || {})[d.id]
      const sm = (smart.disks || {})[d.id]
      // After a swap, the computer runs from one of its own backup disks.
      const isSystem = Boolean(sys && (state.systemBackupId || sys.id) === d.id)
      const where = isSystem ? '<b>this computer runs from it now</b>'
        : !connected.has(d.id)
        ? 'not connected' + (seenAt ? ', last connected ' + esc(when(seenAt)) + ' (' + esc(ago(seenAt)) + ')' : '')
        : busy === d.id ? '<span class="warning">copying now: don\'t unplug it</span>' : 'connected · safe to unplug'
      const tooSmall = boot && d.size && boot.used > d.size * 0.95
      return `<div class="backup">
        ${label(d)}<br>
        <span class="hint">${where}</span><br>
        Last good clone: ${st.lastOk ? esc(when(st.lastOk)) + ' (' + esc(ago(st.lastOk)) + ')' : 'none yet'}${st.lastResult && st.lastResult !== 'ok' ? ' · last try: <span class="result-' + esc(st.lastResult) + '">' + esc(st.lastResult) + '</span>' : ''}
        ${tooSmall ? `<br><span class="warning">${esc(d.name)} is too small for what this computer uses.</span>` : ''}
        ${!connected.has(d.id) && !isSystem ? '<br>' + labelReminder(d) : ''}
        ${info('disk:' + d.id, 'Health, space and checks',
          smartDetails(sm) +
          (st.cloneSize ? `<p>After its last clone: ${esc(size(st.cloneSize - st.cloneFree))} used, ${esc(size(st.cloneFree))} free</p>${bar(st.cloneSize - st.cloneFree, st.cloneSize)}` : '<p>Space is measured after its first clone.</p>') +
          checkLine(st) + `<p>${speedLine(d.id)}</p>` +
          `<button class="secondary" data-rename="${esc(d.id)}">Rename</button>
           <button class="secondary" data-speed="${esc(d.id)}" ${!connected.has(d.id) || running ? 'disabled' : ''}>Test speed</button>
           <button class="secondary" data-forget="${esc(d.id)}">Remove from backup disks</button>`)}
      </div>`
    }).join('') || 'no backup disk yet: see <b>2. Add a backup disk</b>')
    $('turns').textContent = backups.length >= 2
      ? `The ${backups.length} disks take turns: each copy goes to the connected disk whose copy is the oldest. A disk that is not connected is simply left for later.`
      : backups.length === 1 ? `There is one backup disk, so every copy goes to ${backups[0].name}.` : ''

    const gone = state.unplugged || []
    $('unplugged').hidden = !gone.length
    $('unplugged').innerHTML = gone.length
      ? `⚠ ${gone.map((d) => `${label(backupName(d.id) || d)} was unplugged ${esc(when(d.at))}`).join('; ')}. If it wasn't you, find out who.` +
        gone.map((d) => backupName(d.id)).filter(Boolean).map((d) => '<br>' + labelReminder(d)).join('') +
        ' <br><button data-action="unplug-ok" class="secondary">It was me</button>'
      : ''

    const last = state.history[0]
    const lastDisk = last && last.disk ? { ...last.disk, ...(backupName(last.disk.id) || {}) } : null
    $('lastClone').innerHTML = last
      ? `${esc(when(last.endedAt))} · <span class="result-${esc(last.result)}">${esc(last.result)}</span>${last.reason ? ' – ' + esc(last.reason) : ''}` +
        (lastDisk ? `<br>${label(lastDisk)}` : '')
      : 'none yet'
    const scheduled = config.schedule && config.schedule.enabled
    const next = nextDisk()
    const runsFrom = runsFromBackup()
    $('nextClone').innerHTML = (scheduled ? esc(state.nextRun || 'scheduled') : 'not scheduled') +
      (backups.length ? '<br>' + (next ? label(next)
        : runsFrom ? `<span class="warning">none: this computer runs from ${esc(runsFrom.name)}, and a copy cannot go onto the disk it runs from</span>`
          : '<span class="warning">no backup disk connected</span>') : '')
    $('cloneNow').disabled = state.setup !== 'ok' || !backups.length
    if (running) {
      const at = STEPS.findIndex(([key]) => key === s.phase)
      $('steps').innerHTML = STEPS.map(([key, text], i) =>
        `<li class="${i < at ? 'done' : i === at ? 'current' : ''}">${esc(text)}</li>`).join('')
      $('runDisk').innerHTML = s.disk ? label(s.disk, s.disk.name || 'New disk') : '–'
      $('runTime').textContent = duration(s.startedAt, new Date().toISOString())
      $('runDetail').textContent = s.detail || '–'
    }
  }

  function renderAdd () {
    const backups = (state.config && state.config.disks) || []
    const running = (state.status || {}).state === 'running'
    const others = state.disks.filter((d) => !d.backup)
    draw($('otherDisks'), others.map((d) => `<div class="disk">
        <div class="title">${label(d, d.usedBefore ? d.usedBefore.join(' / ') : d.model || d.name)}</div>
        ${d.usedBefore ? `<div class="meta">Used before as backup disk${d.lastCopy ? ', last copy ' + esc(when(d.lastCopy)) : ''}. It may still hold an older copy.</div>` : ''}
        <div class="meta">${esc(d.path)}${d.tran ? ' · ' + esc(d.tran.toUpperCase()) : ''}${d.mounted ? ' · mounted: unmount it before using it' : ''}</div>
        <div class="meta">${d.id ? speedLine(d.id) : ''}</div>
        ${d.id ? `<button class="secondary" data-speed="${esc(d.id)}" ${running || state.setup !== 'ok' ? 'disabled' : ''}>Test speed</button>` : ''}
        ${backups.length < 3 && d.id ? `<button data-prepare="${esc(d.id)}" ${d.mounted || state.setup !== 'ok' || running ? 'disabled' : ''}>Use as backup disk</button>` : ''}
      </div>`).join('') || '<p class="hint">No other disk connected. Connect a USB disk: it is tested for speed by itself, and can then be made a backup disk.</p>')
  }

  function renderSecurity () {
    $('pinState').innerHTML = state.pinRequired
      ? '<span class="result-ok">A PIN is set.</span> Actions on this page ask for it.'
      : 'No PIN: anyone logged in to Signal K as an administrator can use this page.'
    $('setPin').textContent = state.pinRequired ? 'Change PIN' : 'Set PIN'
    $('removePin').hidden = !state.pinRequired
    if (!dirty.security) $('warnUnplugged').checked = state.warnUnplugged !== false
  }

  function renderVault () {
    const v = state.vault
    $('vaultState').innerHTML = v
      ? `<span class="result-ok">Set ${esc(when(v.createdAt))}.</span> Every new copy locks its passwords with it.` +
        (v.changedAt && v.changedAt !== v.createdAt ? ` Changed ${esc(when(v.changedAt))}.` : '')
      : 'Not set: the passwords on the backup disks lie open to whoever takes one.'
    $('vaultNew').hidden = Boolean(v)
    $('vaultSet').hidden = !v
    if (!dirty.vaultExtra) $('vaultExtra').value = ((state.config && state.config.vaultExtra) || []).join('\n')
    const l = state.locked
    $('locked').hidden = !l
    if (!l) return
    $('lockedForm').hidden = Boolean(l.restoringAt)
    $('lockedWhy').textContent = l.restoringAt
      ? 'Putting them back now. Signal K restarts, and this page comes back by itself in a minute or two.'
      : (l.problem ? `Putting them back failed: ${l.problem}. ` : '') +
        `This computer runs from a backup copy made ${when(l.sealedAt)}. Its ${l.files} ${l.files === 1 ? 'file' : 'files'} with passwords (Tailscale, SSH keys, plugin tokens, the browsers' saved passwords and the like) are in its vault. ` +
        'Type the master password, or the code on the recovery sheet, to put them back.'
  }

  function renderTelegram () {
    const t = state.telegram
    const ac = (t && t.alertCenter) || { notifiers: [], forwardsWarnings: [] }
    $('tgAlertCenterRow').hidden = !ac.notifiers.length
    if (!dirty.telegram && t) {
      for (const r of document.querySelectorAll('input[name=tgSource]')) r.checked = r.value === t.source
      $('tgNotifier').innerHTML = ac.notifiers.map((n) => `<option ${n === t.notifier ? 'selected' : ''}>${esc(n)}</option>`).join('')
      $('tgChat').value = t.chatId || ''
      $('tgToken').value = ''
      $('tgToken').placeholder = t.tokenSet ? 'saved; paste a new one to change the bot' : '123456789:AAEhBOw…'
      if (t.tokenSet && t.botName && !$('tgTokenStatus').textContent) {
        $('tgTokenStatus').className = 'status ok'
        $('tgTokenStatus').textContent = `✓ Bot @${t.botName}`
      }
      if (t.chatId && !$('tgChatStatus').textContent) {
        $('tgChatStatus').className = 'status ok'
        $('tgChatStatus').textContent = '✓ Chat connected'
      }
      $('tgEachCopy').checked = t.eachCopy !== false
      $('tgMonthly').checked = t.monthly !== false
    }
    const source = (document.querySelector('input[name=tgSource]:checked') || {}).value || 'off'
    $('tgOwn').hidden = source !== 'own'
    const bot = t && t.botName
    $('tgOpenBot').hidden = !bot
    if (bot) {
      $('tgOpenBot').href = 'https://t.me/' + encodeURIComponent(bot)
      $('tgOpenBot').textContent = 'Open @' + bot
    }
    $('tgDetect').hidden = !(t && t.tokenSet)
    $('tgNotifier').disabled = source !== 'alert-center'
    const notes = []
    if (ac.forwardsWarnings.length) {
      notes.push('Alert Center already passes Signal K warnings on to Telegram, so a failed backup or an unplugged disk reaches you through Alert Center, once, not twice.')
    }
    notes.push('If Signal K does not start again after a backup, the message comes straight from this computer, without Signal K.')
    $('tgNote').textContent = notes.join(' ')
  }

  // Every disk ever used for backups, and disks connected for a while.
  function renderDiskHistory () {
    const here = new Set(state.disks.map((d) => d.id))
    const seen = state.lastSeen || {}
    const seenText = (id) => here.has(id) ? 'connected now' : seen[id] ? 'last seen ' + esc(when(seen[id])) : ''
    const rows = (state.ledger || []).map((d) => ({
      html: `<td>${label({ ...d, name: d.names.join(' / ') })}</td><td>${esc(d.copies)}</td>
        <td>${d.lastCopy ? esc(when(d.lastCopy)) + '<br><span class="hint">' + esc(ago(d.lastCopy)) + '</span>' : 'never'}</td>
        <td>${d.active ? 'backup disk' : 'removed ' + esc(when(d.removedAt))}<br><span class="hint">${seenText(d.id)}</span></td>`
    }))
    const inLedger = new Set((state.ledger || []).map((d) => d.id))
    for (const d of state.before || []) {
      if (inLedger.has(d.id)) continue
      rows.push({ html: `<td>${label(d, d.model || 'disk')}</td><td>0</td><td>never</td><td>never a backup disk<br><span class="hint">last seen ${esc(when(d.lastSeen))}</span></td>` })
    }
    $('diskHistory').innerHTML = rows.map((r) => `<tr>${r.html}</tr>`).join('') || '<tr><td colspan="4" class="hint">No disk yet.</td></tr>'
  }

  function renderSettings () {
    const config = state.config
    if (!config) return
    if (!dirty.schedule) {
      $('schedEnabled').checked = !!config.schedule.enabled
      $('schedTime').value = config.schedule.time
      $('schedDays').innerHTML = DAYS.map((d) =>
        `<label><input type="checkbox" value="${d}" ${config.schedule.days.includes(d) ? 'checked' : ''}> ${d}</label>`).join('')
    }
    if (!dirty.options) {
      $('checkAutopilot').checked = !!config.checkAutopilot
      $('stopDocker').checked = !!config.stopDocker
      $('restDisks').checked = config.restDisks !== false
      $('excludes').value = (config.excludes || []).join('\n')
    }
  }

  // One line per closed section, so the state shows without opening it.
  function renderSummaries () {
    const s = state.status || {}
    const last = state.history[0]
    $('sumNow').textContent = s.state === 'running' ? 'backing up now'
      : last ? `last ${last.result}, ${ago(last.endedAt)}` : 'no clone yet'
    const others = state.disks.filter((d) => !d.backup).length
    $('sumAdd').textContent = others ? `${others} other ${others === 1 ? 'disk' : 'disks'} connected` : 'no other disk connected'
    const sch = state.config && state.config.schedule
    const ex = (state.config && state.config.excludes || []).length
    $('sumSchedule').textContent = [sch && sch.enabled ? `${sch.days.join(', ')} at ${sch.time}` : 'not scheduled',
      `${ex} ${ex === 1 ? 'exclusion' : 'exclusions'}`].join(' · ')
    const t = state.telegram || {}
    $('sumTelegram').textContent = { own: t.botName ? `own bot @${t.botName}` : 'own bot', 'alert-center': `Alert Center's bot`, off: 'off' }[t.source] || 'off'
    $('sumSecurity').textContent = [state.pinRequired ? 'PIN set' : 'no PIN', state.vault ? 'master password set' : 'no master password', state.warnUnplugged !== false ? 'unplug alarm on' : 'unplug alarm off'].join(' · ')
    const n = (state.ledger || []).length
    $('sumHistory').textContent = `${state.history.length} ${state.history.length === 1 ? 'backup' : 'backups'} · ${n} ${n === 1 ? 'disk' : 'disks'}`
  }

  function renderExcludesNote () {
    const notes = (state.excludes || []).map((e) => {
      if (e.kind === 'missing') return `<div>⚠ ${esc(e.path)} is not on this computer.</div>`
      if (e.kind === 'folder' && e.folders) {
        return `<div>⚠ ${esc(e.path)} has ${esc(e.folders)} ${e.folders === 1 ? 'folder' : 'folders'} inside; ${e.folders === 1 ? 'it is' : 'they are'} left out too. <a data-browse="${esc(e.path)}">Check it out</a></div>`
      }
      return ''
    }).filter(Boolean)
    $('excludesNote').innerHTML = notes.join('')
  }

  // The backup disk this computer runs from, after a swap.
  function runsFromBackup () {
    const id = state.systemBackupId
    return id ? (backupName(id) || { id, name: 'a backup disk' }) : null
  }

  // Every disk connected now, for when no backup disk is among them.
  function connectedList () {
    const sys = state.system
    const rows = []
    if (sys) {
      const b = runsFromBackup()
      rows.push(`<li>${label(sys, sys.model)} <span class="hint">${esc(sys.path || '')}</span> – this computer runs from it${b ? `: it is the backup disk <b>${esc(b.name)}</b>` : ''}</li>`)
    }
    for (const d of state.disks) {
      const b = backupName(d.id)
      rows.push(`<li>${label(d, d.model)} <span class="hint">${esc(d.path || '')}</span>${b ? ` – backup disk <b>${esc(b.name)}</b>` : ' – not a backup disk'}</li>`)
    }
    return `<ul>${rows.join('') || '<li>nothing</li>'}</ul>`
  }

  function notice (title, html) {
    $('noticeTitle').textContent = title
    $('noticeBody').innerHTML = html
    if (!$('noticeDialog').open) $('noticeDialog').showModal()
  }

  // Once the copy asked for (or one that ran with the page open) has finished, say how it went.
  function announce () {
    const last = state.history[0]
    if (!last || (state.status || {}).state === 'running') return false
    const name = last.disk ? (backupName(last.disk.id) || last.disk).name || 'the backup disk' : 'the backup disk'
    const what = last.kind === 'prepare' ? 'Preparing the new disk' : 'The copy'
    if (last.result === 'ok') {
      const st = (last.disk && state.diskState[last.disk.id]) || {}
      notice(`${what} finished`,
        `<p class="result-ok">${esc(name)} is up to date: a copy of this computer as it was ${esc(when(last.endedAt))}, made in ${esc(duration(last.startedAt, last.endedAt))}.</p>` +
        checkLine(st))
    } else if (last.result === 'skipped') {
      notice(`${what} did not start`, `<p class="warning">${esc(last.reason || 'skipped')}.</p>` +
        (/no backup disk/.test(last.reason || '') ? '<p>Connected now:</p>' + connectedList() : ''))
    } else {
      notice(`${what} failed`, `<p class="result-failed">${esc(last.reason || 'failed')}.</p><p class="hint">The log, under the history, says more.</p>`)
    }
    return true
  }

  function renderHistory () {
    $('history').innerHTML = state.history.map((h) => `<tr>
      <td>${esc(when(h.startedAt))}${h.kind === 'prepare' ? '<br><span class="hint">preparing a new disk</span>' : ''}</td>
      <td>${h.disk ? label({ ...h.disk, ...(backupName(h.disk.id) || {}) }) : '–'}</td>
      <td>${esc(duration(h.startedAt, h.endedAt))}</td>
      <td><span class="result-${esc(h.result)}">${esc(h.result)}</span>${h.reason ? '<br><span class="hint">' + esc(h.reason) + '</span>' : ''}</td>
    </tr>`).join('') || '<tr><td colspan="4" class="hint">No clone yet.</td></tr>'
  }

  async function refresh () {
    try {
      state = await call('/state')
    } catch (e) {
      if (e.login) {
        banner('Log in to Signal K as an administrator to use this page. <a href="/admin/#/login">Log in</a>', true)
      } else if (wasRunning) {
        banner('Signal K is stopped while the last changes are copied. This page comes back by itself in a couple of minutes.')
      } else {
        banner('Cannot reach Signal K: ' + e.message)
      }
      return schedule()
    }
    banner('')
    const running = (state.status || {}).state === 'running'
    if (wasRunning && !running && !$('log').hidden) showLog()
    const top = state.history[0] ? state.history[0].startedAt + state.history[0].endedAt : ''
    if (!running && ((wasRunning && awaitingAfter === null) || (awaitingAfter !== null && top !== awaitingAfter))) {
      if (announce()) awaitingAfter = null
    }
    wasRunning = running
    renderSetup()
    renderBadge()
    renderNow()
    renderAdd()
    renderSettings()
    renderTelegram()
    renderSecurity()
    renderVault()
    renderDiskHistory()
    renderHistory()
    renderSummaries()
    if (!dirty.options) renderExcludesNote()
    if (running && !$('log').hidden) showLog()
    schedule()
  }

  let pending
  function schedule () {
    clearTimeout(pending)
    pending = setTimeout(refresh, wasRunning ? 3000 : 20000)
  }

  // A call that asks for the PIN when needed and hands back the answer.
  async function callWithPin (path, body) {
    for (let tries = 0; ; tries++) {
      try {
        return await call(path, body)
      } catch (e) {
        if (!(e.pin && e.status === 403) || tries >= 2) throw e
        sessionStorage.removeItem(PIN_KEY)
        const pin = prompt(tries ? 'Wrong PIN. Try again:' : 'PIN for Auto Diskclone Pro:')
        if (!pin) throw e
        sessionStorage.setItem(PIN_KEY, pin.trim())
      }
    }
  }

  async function act (path, body, confirmText) {
    if (confirmText && !confirm(confirmText)) return false
    let done = false
    for (let tries = 0; tries < 3; tries++) {
      try {
        await call(path, body || {})
        done = true
      } catch (e) {
        if (e.pin && e.status === 403) {
          sessionStorage.removeItem(PIN_KEY)
          const pin = prompt(tries ? 'Wrong PIN. Try again:' : 'PIN for Auto Diskclone Pro:')
          if (pin) { sessionStorage.setItem(PIN_KEY, pin.trim()); continue }
        } else {
          alert(e.login ? 'Log in to Signal K as an administrator first.' : e.message)
        }
      }
      break
    }
    setTimeout(refresh, 1200)
    return done
  }

  function forget (id) {
    const d = state.config.disks.find((x) => x.id === id)
    act('/forget', { id }, `Remove ${d ? d.name : 'this disk'} from the backup disks? It gets no more copies. Nothing on it is erased, so the copy it has now still works.`)
  }

  function rename (id) {
    const d = state.config.disks.find((x) => x.id === id)
    if (!d) return
    const name = prompt(`A name for this disk. Its code, ${d.code || 'its tag'}, stays the same: that is what to write on the disk.`, d.name)
    if (name === null || !name.trim() || name.trim() === d.name) return
    act('/rename', { id, name: name.trim() })
  }

  function openPrepare (id) {
    const d = state.disks.find((x) => x.id === id)
    if (!d) return
    preparing = d
    $('prepareWhat').textContent = `${d.model || d.name}, ${size(d.size)}, at ${d.path}.`
    $('prepareCode').textContent = '🏷 ' + nextCode()
    $('prepareName').textContent = d.name
    $('prepareConfirm').value = ''
    $('prepareGo').disabled = true
    $('prepareDialog').showModal()
  }

  $('prepareConfirm').oninput = () => {
    $('prepareGo').disabled = !preparing || $('prepareConfirm').value.trim() !== preparing.name
  }
  $('prepareDialog').onclose = () => {
    if ($('prepareDialog').returnValue === 'ok' && preparing && $('prepareConfirm').value.trim() === preparing.name) {
      act('/prepare', { id: preparing.id, path: preparing.path })
    }
    preparing = null
  }

  async function showLog () {
    $('log').hidden = false
    $('showLog').textContent = 'Refresh log'
    try {
      $('log').textContent = (await call('/log')) || 'No clone yet.'
      $('log').scrollTop = $('log').scrollHeight
    } catch (e) { /* keep what is shown */ }
  }

  $('showLog').onclick = showLog
  $('cloneNow').onclick = async () => {
    const next = nextDisk()
    if (!next) {
      const b = runsFromBackup()
      return notice('No backup disk to copy to',
        (b ? `<p>This computer runs from <b>${esc(b.name)}</b>, one of its backup disks, and a copy cannot go onto the disk it runs from.</p>`
          : '<p>None of the backup disks is connected, so there is nothing to copy to.</p>') +
        '<p>Connected now:</p>' + connectedList() +
        `<p>Connect ${((state.config && state.config.disks) || []).filter((d) => d.id !== (b && b.id)).map((d) => `<b>${esc(d.name)}</b>${d.code ? ' ' + tag(d.code) : ''}`).join(' or ') || 'a backup disk'} and try again.</p>`)
    }
    const top = state.history[0] ? state.history[0].startedAt + state.history[0].endedAt : ''
    if (await act('/clone', {},
      `Copy this computer to ${next.name}${next.code ? ' (' + next.code + ')' : ''} now? Everything on ${next.name} is replaced by today's copy. Signal K stops for a couple of minutes near the end and starts again by itself.`)) {
      awaitingAfter = top
    }
  }
  $('cancel').onclick = () => act('/cancel', {},
    'Stop the copy? If Signal K was stopped, it starts again. The backup disk is left half updated until the next copy finishes the job.')
  $('copySetup').onclick = () => navigator.clipboard && navigator.clipboard.writeText(state.setupCommand)

  for (const id of ['schedEnabled', 'schedTime']) $(id).addEventListener('input', () => { dirty.schedule = true })
  $('schedDays').addEventListener('change', () => { dirty.schedule = true })
  for (const id of ['checkAutopilot', 'stopDocker', 'restDisks', 'excludes']) $(id).addEventListener('input', () => { dirty.options = true })

  $('saveSchedule').onclick = async () => {
    const days = [...document.querySelectorAll('#schedDays input:checked')].map((i) => i.value)
    if (!days.length) return alert('Choose at least one day.')
    dirty.schedule = false
    await act('/settings', { schedule: { enabled: $('schedEnabled').checked, days, time: $('schedTime').value } })
  }
  for (const id of ['tgNotifier', 'tgToken', 'tgChat', 'tgEachCopy', 'tgMonthly']) {
    $(id).addEventListener('input', () => { dirty.telegram = true })
  }
  for (const r of document.querySelectorAll('input[name=tgSource]')) {
    r.addEventListener('change', () => { dirty.telegram = true; renderTelegram() })
  }
  $('saveTelegram').onclick = async () => {
    const source = (document.querySelector('input[name=tgSource]:checked') || {}).value || 'off'
    const body = { source, eachCopy: $('tgEachCopy').checked, monthly: $('tgMonthly').checked }
    if (source === 'alert-center') body.notifier = $('tgNotifier').value
    if (source === 'own') body.chatId = $('tgChat').value.trim()
    if (await act('/telegram', body)) dirty.telegram = false
  }
  function say (id, cls, text) {
    $(id).className = 'status ' + cls
    $(id).textContent = text
  }
  $('tgCheckToken').onclick = async () => {
    const token = $('tgToken').value.trim()
    if (!token) return say('tgTokenStatus', 'bad', 'Paste the token BotFather gave you.')
    say('tgTokenStatus', '', 'Checking with Telegram…')
    try {
      const r = await callWithPin('/telegram-token', { token })
      $('tgToken').value = ''
      say('tgTokenStatus', 'ok', `✓ Bot @${r.username} saved. Now step 3.`)
      say('tgChatStatus', '', '')
      dirty.telegram = false
      await refresh()
    } catch (e) {
      say('tgTokenStatus', 'bad', e.message)
    }
  }
  async function detectChat () {
    say('tgChatStatus', '', 'Waiting for you to press Start in your bot…')
    try {
      const r = await callWithPin('/telegram-detect', {})
      say('tgChatStatus', 'ok', `✓ Connected${r.name ? ' with ' + r.name : ''}. A message is on its way.`)
      dirty.telegram = false
      await refresh()
    } catch (e) {
      say('tgChatStatus', 'bad', e.message)
    }
  }
  $('tgOpenBot').addEventListener('click', () => setTimeout(detectChat, 300))
  $('tgDetect').onclick = detectChat

  $('testTelegram').onclick = async () => {
    if (dirty.telegram) return alert('Save first, then send the test message.')
    if (await act('/telegram-test', {})) alert('Sent. Check Telegram.')
  }


  // Choosing folders not to copy, biggest first.
  let excludesBefore = ''
  const chosen = () => $('excludes').value.split('\n').map((x) => x.trim()).filter(Boolean)
  async function openFolder (folder) {
    $('folderPath').innerHTML = folder.split('/').filter(Boolean).reduce((acc, part) => {
      const at = (acc.at + '/' + part)
      acc.html += ` / <a data-open="${esc(at)}">${esc(part)}</a>`
      acc.at = at
      return acc
    }, { html: '<a data-open="/">This computer</a>', at: '' }).html
    $('folderList').innerHTML = '<p class="hint" style="padding:8px">Measuring the folders… the first time can take a minute or two.</p>'
    for (const a of document.querySelectorAll('#folderPath [data-open]')) a.onclick = () => openFolder(a.dataset.open)
    try {
      const r = await call('/sizes?path=' + encodeURIComponent(folder))
      const out = new Set(chosen())
      $('folderList').innerHTML = r.folders.map((f) => `<div class="folder${out.has(f.path) ? ' out' : ''}">
          ${f.kind === 'file'
            ? `<span class="name">📄 ${esc(f.path.split('/').pop())}</span>`
            : `<a class="name open" data-open="${esc(f.path)}" title="Open">📁 ${esc(f.path.split('/').pop())}</a>`}
          <span class="hint">${esc(size(f.size))}${f.folders ? ` · ${esc(f.folders)} ${f.folders === 1 ? 'folder' : 'folders'} inside` : ''}</span>
          ${f.needed
            ? '<span class="needed" title="The copy needs it to start, so it is always copied">🔒 always copied</span>'
            : `<button type="button" data-toggle="${esc(f.path)}">${out.has(f.path) ? 'Copy it' : "Don't copy"}</button>`}
        </div>`).join('') + (r.more ? `<p class="hint" style="padding:8px">and ${esc(r.more)} smaller ones.</p>` : '') ||
        '<p class="hint" style="padding:8px">Empty.</p>'
      for (const b of document.querySelectorAll('#folderList [data-open]')) b.onclick = () => openFolder(b.dataset.open)
      for (const b of document.querySelectorAll('#folderList [data-toggle]')) {
        b.onclick = () => {
          const list = chosen()
          const p = b.dataset.toggle
          $('excludes').value = (list.includes(p) ? list.filter((x) => x !== p) : list.concat(p)).join('\n')
          dirty.options = true
          const row = b.closest('.folder')
          row.classList.toggle('out')
          b.textContent = row.classList.contains('out') ? 'Copy it' : "Don't copy"
        }
      }
    } catch (e) {
      $('folderList').innerHTML = `<p class="warning" style="padding:8px">${esc(e.login ? 'Log in to Signal K as an administrator first.' : e.message)}</p>`
    }
  }
  function browse (folder) {
    excludesBefore = $('excludes').value
    $('foldersDialog').returnValue = ''
    $('foldersDialog').showModal()
    openFolder(folder)
  }
  $('chooseFolders').onclick = () => browse('/')
  $('foldersDialog').onclose = () => {
    if ($('foldersDialog').returnValue === 'save') $('saveOptions').click()
    else $('excludes').value = excludesBefore
  }

  $('saveOptions').onclick = async () => {
    const excludes = $('excludes').value.split('\n').map((s) => s.trim()).filter(Boolean)
    dirty.options = false
    await act('/settings', { excludes, checkAutopilot: $('checkAutopilot').checked, stopDocker: $('stopDocker').checked, restDisks: $('restDisks').checked })
  }

  // One click handler for the buttons drawn inside the cards.
  document.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-forget],[data-rename],[data-prepare],[data-speed],[data-action],[data-browse]')
    if (!b) return
    if (b.dataset.forget) forget(b.dataset.forget)
    else if (b.dataset.rename) rename(b.dataset.rename)
    else if (b.dataset.prepare) openPrepare(b.dataset.prepare)
    else if (b.dataset.browse) browse(b.dataset.browse)
    else if (b.dataset.speed) testSpeed(b, b.dataset.speed)
    else if (b.dataset.action === 'smart') { b.disabled = true; b.textContent = 'Reading the disks…'; act('/smart', {}) }
    else if (b.dataset.action === 'unplug-ok') act('/unplug-ok', {})
  })

  async function testSpeed (button, id) {
    button.disabled = true
    button.textContent = 'Testing… up to a minute'
    try {
      await callWithPin('/speedtest', { id })
    } catch (e) {
      alert(e.login ? 'Log in to Signal K as an administrator first.' : e.message)
    }
    refresh()
  }

  $('setPin').onclick = async () => {
    const pin = $('newPin').value.trim()
    if (pin.length < 4 || /\s/.test(pin)) return alert('A PIN has 4 or more characters, without spaces.')
    if (await act('/security', { pin })) {
      sessionStorage.setItem(PIN_KEY, pin)
      $('newPin').value = ''
      alert('PIN set. Keep it somewhere safe.')
    }
  }
  $('removePin').onclick = async () => {
    if (await act('/security', { pin: '' }, 'Remove the PIN? Anyone logged in to Signal K as an administrator can then use this page.')) {
      sessionStorage.removeItem(PIN_KEY)
    }
  }
  $('warnUnplugged').addEventListener('change', async () => {
    dirty.security = true
    await act('/security', { warnUnplugged: $('warnUnplugged').checked })
    dirty.security = false
  })

  // The master password: sent once to the helper, never kept here.
  async function vault (body) {
    try {
      return await callWithPin('/vault', body)
    } catch (e) {
      alert(e.login ? 'Log in to Signal K as an administrator first.' : e.message)
      return null
    } finally {
      setTimeout(refresh, 800)
    }
  }
  function newPassword (a, b) {
    const pw = $(a).value
    if (pw.length < 10) { alert('The master password needs 10 characters or more. A short sentence is easy to remember and hard to guess.'); return null }
    if (pw !== $(b).value) { alert('The two passwords are not the same.'); return null }
    return pw
  }
  let recovery = ''
  function printSheet () {
    const codes = ((state.config && state.config.disks) || []).map((d) => `${esc(d.code || '')} ${esc(d.name)}`).join(', ') || 'none yet'
    const w = window.open('', '_blank')
    if (!w) return alert('The browser blocked the sheet. Write the code down instead.')
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Auto Diskclone Pro recovery sheet</title>
      <style>body{font-family:system-ui,sans-serif;max-width:640px;margin:40px auto;color:#000}
      .code{font:700 26px ui-monospace,monospace;letter-spacing:2px;border:2px solid #000;padding:16px;text-align:center;margin:24px 0}
      li{margin:6px 0}</style></head><body>
      <h1>Auto Diskclone Pro: recovery sheet</h1>
      <p>Computer <b>${esc(location.hostname)}</b> · made ${esc(new Date().toLocaleDateString())}</p>
      <div class="code">${esc(recovery)}</div>
      <p>This code opens the passwords locked on the backup disks of this computer, in place of the master password.</p>
      <ol><li>Swap in a backup disk and start the computer.</li>
      <li>From the boat's network, open Signal K, then Webapps, then Auto Diskclone Pro.</li>
      <li>Type this code where it asks for the master password and press Unlock.</li></ol>
      <p><b>Keep this sheet at home, never with the backup disks.</b> The sheet and a disk together open everything on it.</p>
      <p>Backup disks: ${codes}</p></body></html>`)
    w.document.close()
    w.focus()
    w.print()
  }
  $('printRecovery').onclick = printSheet
  $('recoveryDialog').addEventListener('close', () => { recovery = ''; $('recoveryCode').textContent = '' })
  $('vaultCreate').onclick = async () => {
    const password = newPassword('vaultPw1', 'vaultPw2')
    if (!password) return
    const r = await vault({ do: 'create', password })
    if (!r || !r.recovery) return
    $('vaultPw1').value = $('vaultPw2').value = ''
    recovery = r.recovery
    $('recoveryCode').textContent = recovery
    $('recoveryDialog').showModal()
  }
  $('vaultTest').onclick = async () => {
    const r = await vault({ do: 'check', password: $('vaultCurrent').value })
    if (r) alert(r.ok ? (r.by === 'recovery' ? 'That is the code of the recovery sheet: it works.' : 'That is the master password.') : 'That is neither the master password nor the code on the recovery sheet.')
  }
  $('vaultChange').onclick = async () => {
    const password = newPassword('vaultNew1', 'vaultNew2')
    if (!password) return
    if (await vault({ do: 'change', current: $('vaultCurrent').value, password })) {
      for (const id of ['vaultCurrent', 'vaultNew1', 'vaultNew2']) $(id).value = ''
      alert('Changed. New copies use the new password; the recovery sheet stays the same.')
    }
  }
  $('vaultOff').onclick = async () => {
    if (!confirm('Turn the master password off? From the next copy on, passwords lie open on the backup disks again.')) return
    if (await vault({ do: 'off', password: $('vaultCurrent').value })) $('vaultCurrent').value = ''
  }
  $('vaultExtra').addEventListener('input', () => { dirty.vaultExtra = true })
  $('saveVaultExtra').onclick = async () => {
    const vaultExtra = $('vaultExtra').value.split('\n').map((l) => l.trim()).filter(Boolean)
    if (await act('/settings', { vaultExtra })) dirty.vaultExtra = false
  }
  // Long passwords and recovery codes: show what is typed, on request.
  for (const btn of document.querySelectorAll('[data-show]')) {
    btn.onclick = () => {
      const input = $(btn.dataset.show)
      const hidden = input.type === 'password'
      input.type = hidden ? 'text' : 'password'
      btn.textContent = hidden ? 'Hide' : 'Show'
      input.focus()
    }
  }

  $('unlock').onclick = async () => {
    const r = await vault({ do: 'unlock', password: $('unlockPw').value })
    if (!r) return
    $('unlockPw').value = ''
    $('lockedForm').hidden = true
    $('lockedWhy').textContent = `Putting ${r.files} ${r.files === 1 ? 'file' : 'files'} back. Signal K restarts, and this page comes back by itself in a minute or two. Close and open the browser afterwards, so it finds its saved passwords again.`
  }

  // Each time the page is opened, only 1. Now is unfolded, also when coming back to it.
  function foldSections () {
    for (const d of document.querySelectorAll('details.section')) d.open = d.id === 'now'
  }
  window.addEventListener('pageshow', foldSections)
  foldSections()

  refresh()
})()
