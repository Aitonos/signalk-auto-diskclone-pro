// Disk Clone page. Plain script, no build step.
(() => {
  const API = '/plugins/signalk-disk-clone'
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
  let preparing = null
  const dirty = { schedule: false, options: false, telegram: false }
  const PIN_KEY = 'signalk-disk-clone-pin'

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
  const label = (d, name) => {
    if (!d) return '–'
    const shown = name || d.name || d.model || 'disk'
    return `<b>${esc(shown)}</b> <span class="hint">${esc(hardware(d, shown))}</span>`
  }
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
    if (body !== undefined && pin) headers['X-Disk-Clone-Pin'] = pin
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
    for (const id of ['cloneNow', 'saveSchedule', 'saveOptions', 'saveTelegram', 'testTelegram', 'readSmart',
      'chooseFolders', 'tgCheckToken', 'tgDetect']) {
      $(id).disabled = state.setup !== 'ok'
    }
  }

  function renderNow () {
    const s = state.status || {}
    const running = s.state === 'running'
    $('idle').hidden = running
    $('running').hidden = !running
    const sys = state.system
    const origin = state.origin
    $('systemDisk').innerHTML = sys
      ? `${label(sys, sys.model)}${origin ? ' <span class="sticker">Origin: backup copy</span>' : ''}` +
        (origin ? `<br><span class="hint">This disk is a backup copy made ${esc(when(origin.copiedAt))}${origin.from && origin.from.model ? ' from ' + esc(origin.from.model) + (origin.from.serial ? ' (serial ' + esc(origin.from.serial) + ')' : '') : ''}${origin.to && origin.to.name ? ', where it was called ' + esc(origin.to.name) : ''}.</span>` : '')
      : '–'
    const last = state.history[0]
    const lastDisk = last && last.disk ? { ...last.disk, ...(backupName(last.disk.id) || {}) } : null
    $('lastClone').innerHTML = last
      ? `${esc(when(last.endedAt))} · <span class="result-${esc(last.result)}">${esc(last.result)}</span>${last.reason ? ' – ' + esc(last.reason) : ''}` +
        (lastDisk ? `<br>${label(lastDisk)}` : '')
      : 'none yet'
    const scheduled = state.config && state.config.schedule && state.config.schedule.enabled
    const next = nextDisk()
    $('nextClone').innerHTML = (scheduled ? esc(state.nextRun || 'scheduled') : 'not scheduled') +
      (state.config && state.config.disks.length
        ? '<br>' + (next ? label(next) : '<span class="warning">no backup disk connected</span>')
        : '')
    $('cloneNow').disabled = state.setup !== 'ok' || !(state.config && state.config.disks.length)
    if (running) {
      const at = STEPS.findIndex(([key]) => key === s.phase)
      $('steps').innerHTML = STEPS.map(([key, label], i) =>
        `<li class="${i < at ? 'done' : i === at ? 'current' : ''}">${esc(label)}</li>`).join('')
      $('runDisk').innerHTML = s.disk ? label(s.disk, s.disk.name || 'New disk') : '–'
      $('runTime').textContent = duration(s.startedAt, new Date().toISOString())
      $('runDetail').textContent = s.detail || '–'
    }
  }

  function renderDisks () {
    const config = state.config || { disks: [] }
    const connected = new Map(state.disks.map((d) => [d.id, d]))
    const backups = config.disks || []
    const busy = (state.status || {}).state === 'running' && (state.status.disk || {}).id
    $('disksTitle').textContent = backups.length === 1 ? 'Backup disk' : 'Backup disks'
    $('turns').textContent = backups.length >= 2
      ? `The ${backups.length} disks take turns: each copy goes to the connected disk whose copy is the oldest. A disk that is not connected is simply left for later.`
      : backups.length === 1
        ? `There is one backup disk, so every copy goes to ${backups[0].name}.`
        : 'No backup disk yet. Connect a USB disk at least as big as what this computer uses, and choose it below.'
    const connectedBackups = backups.filter((d) => connected.has(d.id)).length
    $('sumDisks').textContent = backups.length
      ? `${backups.length} ${backups.length === 1 ? 'disk' : 'disks'}, ${connectedBackups} connected`
      : 'none yet'
    $('backupDisks').innerHTML = backups.map((d) => {
      const st = state.diskState[d.id] || {}
      const here = connected.get(d.id)
      const seenAt = (state.lastSeen || {})[d.id]
      return `<div class="disk">
        <div class="title">${label(d)}</div>
        <div class="meta">${!here ? 'Not connected' + (seenAt ? ' · last connected ' + esc(when(seenAt)) + ' (' + esc(ago(seenAt)) + ')' : '') : busy === d.id ? '<span class="warning">Copying now: don\'t unplug it</span>' : 'Connected · safe to unplug'}</div>
        <div class="meta">Last good clone: ${st.lastOk ? esc(when(st.lastOk)) + ' (' + esc(ago(st.lastOk)) + ')' : 'none yet'}${st.lastResult && st.lastResult !== 'ok' ? ' · last try: <span class="result-' + esc(st.lastResult) + '">' + esc(st.lastResult) + '</span>' : ''}</div>
        ${checkLine(st)}
        <button class="secondary" data-rename="${esc(d.id)}">Rename</button>
        <button class="secondary" data-forget="${esc(d.id)}">Remove from backup disks</button>
      </div>`
    }).join('') || '<p class="hint">None.</p>'
    const others = state.disks.filter((d) => !d.backup)
    $('otherDisks').innerHTML = others.map((d) => `<div class="disk">
        <div class="title">${label(d, d.usedBefore ? d.usedBefore.join(' / ') : d.model || d.name)}</div>
        ${d.usedBefore ? `<div class="meta">Used before as backup disk${d.lastCopy ? ', last copy ' + esc(when(d.lastCopy)) : ''}. It may still hold an older copy.</div>` : ''}
        <div class="meta">${esc(d.path)}${d.tran ? ' · ' + esc(d.tran.toUpperCase()) : ''}${d.mounted ? ' · mounted: unmount it before using it' : ''}</div>
        ${backups.length < 3 && d.id ? `<button data-prepare="${esc(d.id)}" ${d.mounted || state.setup !== 'ok' || (state.status || {}).state === 'running' ? 'disabled' : ''}>Use as backup disk</button>` : ''}
      </div>`).join('') || '<p class="hint">None.</p>'
    $('beforeDisks').innerHTML = (state.before || []).map((d) => `<div class="disk">
        <div class="title">${label(d, d.usedBefore ? d.usedBefore.join(' / ') : d.model)}</div>
        <div class="meta">Last connected ${esc(when(d.lastSeen))} (${esc(ago(d.lastSeen))})${d.usedBefore ? ' · last copy ' + (d.lastCopy ? esc(when(d.lastCopy)) : 'none') : ''}</div>
      </div>`).join('') || '<p class="hint">None.</p>'
    for (const b of document.querySelectorAll('[data-forget]')) b.onclick = () => forget(b.dataset.forget)
    for (const b of document.querySelectorAll('[data-rename]')) b.onclick = () => rename(b.dataset.rename)
    for (const b of document.querySelectorAll('[data-prepare]')) b.onclick = () => openPrepare(b.dataset.prepare)
  }

  // What the last check of a backup disk's copy found.
  function checkLine (st) {
    if (!st.checkedAt) return ''
    const fsck = { clean: 'file system clean', corrected: 'file system had small faults, now fixed', errors: '<span class="warning">file system has errors</span>', 'not checked': 'file system not checked' }[st.fsck] || ''
    const boot = st.bootOk === true ? 'starts on its own' : st.bootOk === false ? '<span class="warning">might not start: its start-up files point at another disk</span>' : ''
    return `<div class="meta">Check of the copy: ${[fsck, boot].filter(Boolean).join(' · ')}</div>`
  }

  function smartLine (s) {
    if (!s) return 'not read yet'
    if (!s.available) return esc(s.note || 'no readings')
    const parts = s.problems && s.problems.length
      ? [`<span class="warning">problems: ${esc(s.problems.join(', '))}</span>`]
      : ['<span class="result-ok">healthy</span>']
    if (s.percentUsed != null) parts.push(`${esc(s.percentUsed)}% worn`)
    if (s.temperature != null) parts.push(`${esc(s.temperature)} °C`)
    if (s.powerOnHours != null) parts.push(`${esc(s.powerOnHours)} hours switched on`)
    return parts.join(' · ')
  }

  function renderHealth () {
    const smart = state.smart
    const sys = state.system
    const rows = [`<div class="health">${sys ? label(sys, "This computer's disk") : "<b>This computer's disk</b>"}<br>${smartLine(smart && smart.system)}</div>`]
    for (const d of (state.config || { disks: [] }).disks) {
      const s = smart && smart.disks && smart.disks[d.id]
      const here = state.disks.some((x) => x.id === d.id)
      rows.push(`<div class="health">${label(d)}<br>${s ? smartLine(s) : here ? 'not read yet' : 'not connected when last read'}</div>`)
    }
    const at = smart && smart.at ? `<p class="hint">Read ${esc(when(smart.at))}.</p>` : ''
    $('health').innerHTML = rows.join('') + (state.smartBusy ? '<p class="hint">Reading the disks…</p>' : at)
    $('readSmart').disabled = state.setup !== 'ok' || state.smartBusy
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
      notes.push('Alert Center already passes Signal K warnings on to Telegram, so a failed backup reaches you through Alert Center, once, not twice.')
    }
    notes.push('If Signal K does not start again after a backup, the message comes straight from this computer, without Signal K.')
    $('tgNote').textContent = notes.join(' ')
  }

  function renderLedger () {
    $('ledger').innerHTML = (state.ledger || []).map((d) => `<tr>
      <td>${esc(d.names.join(' / ') || 'disk')}<br><span class="hint">${esc(d.model || '')} ${esc(size(d.size))}${d.serial ? ' · serial ' + esc(d.serial) : ''}</span></td>
      <td>${esc(d.copies)}</td>
      <td>${d.lastCopy ? esc(when(d.lastCopy)) + '<br><span class="hint">' + esc(ago(d.lastCopy)) + '</span>' : 'never'}</td>
      <td>${d.active ? 'backup disk' : 'removed ' + esc(when(d.removedAt))}</td>
    </tr>`).join('') || '<tr><td colspan="4" class="hint">No disk yet.</td></tr>'
  }

  function renderSpace () {
    const rows = []
    const boot = state.boot
    if (boot) {
      const pct = Math.round(boot.used / boot.size * 100)
      rows.push(`<div>This computer: ${esc(size(boot.used))} used of ${esc(size(boot.size))}</div>
        <div class="bar${pct > 85 ? ' warn' : ''}"><span style="width:${pct}%"></span></div>`)
    }
    for (const d of (state.config || { disks: [] }).disks) {
      const st = state.diskState[d.id] || {}
      if (st.cloneSize) {
        const used = st.cloneSize - st.cloneFree
        const pct = Math.round(used / st.cloneSize * 100)
        rows.push(`<div>${esc(d.name)}, after its last clone: ${esc(size(used))} used, ${esc(size(st.cloneFree))} free</div>
          <div class="bar${pct > 85 ? ' warn' : ''}"><span style="width:${pct}%"></span></div>`)
      } else {
        rows.push(`<div>${esc(d.name)}: ${esc(size(d.size))}; space is measured after its first clone</div>`)
      }
      if (boot && d.size && boot.used > d.size * 0.95) {
        rows.push(`<p class="warning">${esc(d.name)} is too small for what this computer uses.</p>`)
      }
    }
    $('space').innerHTML = rows.join('') || '<p class="hint">–</p>'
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
      $('excludes').value = (config.excludes || []).join('\n')
    }
  }

  // One line per closed section, so the state shows without opening it.
  function renderSummaries () {
    const s = state.status || {}
    const last = state.history[0]
    $('sumNow').textContent = s.state === 'running' ? 'backing up now'
      : last ? `last ${last.result}, ${ago(last.endedAt)}` : 'no clone yet'
    const health = state.health
    const free = (state.config && state.config.disks || []).map((d) => (state.diskState[d.id] || {}).cloneFree).filter((x) => x != null)
    $('sumHealth').textContent = [health ? (health.state === 'normal' ? 'healthy' : 'problems') : 'not read yet',
      free.length ? `${size(Math.min(...free))} free on the backup ${free.length === 1 ? 'disk' : 'disks'}` : ''].filter(Boolean).join(' · ')
    const sch = state.config && state.config.schedule
    const ex = (state.config && state.config.excludes || []).length
    $('sumSchedule').textContent = [sch && sch.enabled ? `${sch.days.join(', ')} at ${sch.time}` : 'not scheduled',
      `${ex} ${ex === 1 ? 'exclusion' : 'exclusions'}`].join(' · ')
    const t = state.telegram || {}
    $('sumTelegram').textContent = { own: t.botName ? `own bot @${t.botName}` : 'own bot', 'alert-center': `Alert Center's bot`, off: 'off' }[t.source] || 'off'
    const n = (state.ledger || []).length
    $('sumLedger').textContent = `${n} ${n === 1 ? 'disk' : 'disks'}`
    $('sumHistory').textContent = last ? `${state.history.length} ${state.history.length === 1 ? 'entry' : 'entries'}` : 'empty'
  }

  function renderExcludesNote () {
    const notes = (state.excludes || []).map((e) => {
      if (e.kind === 'missing') return `${e.path} is not on this computer.`
      if (e.kind === 'folder' && e.folders) return `${e.path} has ${e.folders} ${e.folders === 1 ? 'folder' : 'folders'} inside; ${e.folders === 1 ? 'it is' : 'they are'} left out too.`
      return ''
    }).filter(Boolean)
    $('excludesNote').innerHTML = notes.map((n) => `<div>⚠ ${esc(n)}</div>`).join('')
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
    wasRunning = running
    renderSetup()
    renderBadge()
    renderNow()
    renderDisks()
    renderSpace()
    renderHealth()
    renderSettings()
    renderTelegram()
    renderLedger()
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
        const pin = prompt(tries ? 'Wrong PIN. Try again:' : 'PIN for Disk Clone:')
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
          const pin = prompt(tries ? 'Wrong PIN. Try again:' : 'PIN for Disk Clone:')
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
    const name = prompt('A name for this disk, for example the one on a label stuck on it:', d.name)
    if (name === null || !name.trim() || name.trim() === d.name) return
    act('/rename', { id, name: name.trim() })
  }

  function openPrepare (id) {
    const d = state.disks.find((x) => x.id === id)
    if (!d) return
    preparing = d
    $('prepareWhat').textContent = `${d.model || d.name}, ${size(d.size)}, at ${d.path}.`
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
  $('cloneNow').onclick = () => act('/clone', {},
    'Copy this computer to the backup disk now? Signal K stops for a couple of minutes near the end and starts again by itself.')
  $('cancel').onclick = () => act('/cancel', {},
    'Stop the copy? If Signal K was stopped, it starts again. The backup disk is left half updated until the next copy finishes the job.')
  $('copySetup').onclick = () => navigator.clipboard && navigator.clipboard.writeText(state.setupCommand)

  for (const id of ['schedEnabled', 'schedTime']) $(id).addEventListener('input', () => { dirty.schedule = true })
  $('schedDays').addEventListener('change', () => { dirty.schedule = true })
  for (const id of ['checkAutopilot', 'stopDocker', 'excludes']) $(id).addEventListener('input', () => { dirty.options = true })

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
  $('readSmart').onclick = async () => {
    $('readSmart').disabled = true
    $('health').insertAdjacentHTML('beforeend', '<p class="hint">Reading the disks, this can take a minute…</p>')
    await act('/smart', {})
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
          <span class="name">${esc(f.path.split('/').pop())}</span>
          <span class="hint">${esc(size(f.size))}${f.folders ? ` · ${esc(f.folders)} ${f.folders === 1 ? 'folder' : 'folders'} inside` : ''}</span>
          <button type="button" class="secondary" data-open="${esc(f.path)}">Open</button>
          ${f.needed ? '<span class="hint">needed</span>' : `<button type="button" data-toggle="${esc(f.path)}">${out.has(f.path) ? 'Copy it' : "Don't copy"}</button>`}
        </div>`).join('') || '<p class="hint" style="padding:8px">No folders inside.</p>'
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
  $('chooseFolders').onclick = () => {
    excludesBefore = $('excludes').value
    $('foldersDialog').returnValue = ''
    $('foldersDialog').showModal()
    openFolder('/')
  }
  $('foldersDialog').onclose = () => {
    if ($('foldersDialog').returnValue === 'save') $('saveOptions').click()
    else $('excludes').value = excludesBefore
  }

  $('saveOptions').onclick = async () => {
    const excludes = $('excludes').value.split('\n').map((s) => s.trim()).filter(Boolean)
    dirty.options = false
    await act('/settings', { excludes, checkAutopilot: $('checkAutopilot').checked, stopDocker: $('stopDocker').checked })
  }

  refresh()
})()
