// Fighters Guild Portal — small progressive-enhancement helpers.
(() => {
  'use strict'

  // Inside the Fighters Guild Launcher there is no point offering the launcher.
  if (window.__TAURI_INTERNALS__ || window.__TAURI__) document.documentElement.classList.add('in-launcher')

  // ── copy-to-clipboard: <button data-copy="text…"> ─────────────────────────
  document.addEventListener('click', async e => {
    const btn = e.target.closest('[data-copy]')
    if (!btn) return
    e.preventDefault()
    const text = btn.getAttribute('data-copy')
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      const ta = document.createElement('textarea')
      ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0'
      document.body.appendChild(ta); ta.select()
      try { document.execCommand('copy') } catch {}
      ta.remove()
    }
    const old = btn.textContent
    btn.textContent = 'Copied'
    btn.classList.add('ok')
    setTimeout(() => { btn.textContent = old; btn.classList.remove('ok') }, 1400)
  })

  // ── forum image upload: any <textarea data-upload="/portal/forum/upload"> ──
  // paste an image, drop a file, or use the "add image" button -> inserts
  // ![name](url) at the caret.
  function wireUpload(ta) {
    const url = ta.dataset.upload
    const status = ta.parentElement.querySelector('.upload-status')
    const say = (m, err) => { if (status) { status.textContent = m; status.classList.toggle('error', !!err) } }

    async function send(file) {
      if (!file || !/^image\//.test(file.type)) { say('Only images can be attached.', true); return }
      if (file.size > 8 * 1024 * 1024) { say('Image is over 8 MB.', true); return }
      say('Uploading ' + file.name + '…')
      const fd = new FormData()
      fd.append('file', file, file.name || 'image.png')
      try {
        const res = await fetch(url, { method: 'POST', body: fd })
        const j = await res.json()
        if (!res.ok || !j.url) throw new Error(j.error || res.status)
        insert(ta, `\n![${(file.name || 'image').replace(/[[\]]/g, '')}](${j.url})\n`)
        say('Added ' + file.name)
      } catch (err) {
        say('Upload failed: ' + err.message, true)
      }
    }
    function insert(el, text) {
      const s = el.selectionStart ?? el.value.length
      el.value = el.value.slice(0, s) + text + el.value.slice(el.selectionEnd ?? s)
      el.selectionStart = el.selectionEnd = s + text.length
      el.focus()
    }

    ta.addEventListener('paste', e => {
      const item = [...(e.clipboardData?.items || [])].find(i => i.type.startsWith('image/'))
      if (item) { e.preventDefault(); send(item.getAsFile()) }
    })
    ta.addEventListener('dragover', e => { e.preventDefault(); ta.classList.add('drag') })
    ta.addEventListener('dragleave', () => ta.classList.remove('drag'))
    ta.addEventListener('drop', e => {
      e.preventDefault(); ta.classList.remove('drag')
      const f = e.dataTransfer?.files?.[0]
      if (f) send(f)
    })
    const pick = ta.parentElement.querySelector('[data-pick-image]')
    if (pick) {
      const input = document.createElement('input')
      input.type = 'file'; input.accept = 'image/*'; input.hidden = true
      input.addEventListener('change', () => { if (input.files[0]) send(input.files[0]); input.value = '' })
      pick.after(input)
      pick.addEventListener('click', e => { e.preventDefault(); input.click() })
    }
  }
  document.querySelectorAll('textarea[data-upload]').forEach(wireUpload)

  // ── server background image: <input type=file data-hero-upload> next to a
  // text field -> uploads and fills the sibling text input with the URL ──────
  document.querySelectorAll('input[data-hero-upload]').forEach(input => {
    const field = input.closest('.field')
    const target = field && field.querySelector('input[name="hero_url"]')
    const status = field && field.querySelector('.upload-status')
    const say = (m, err) => { if (status) { status.textContent = m; status.classList.toggle('error', !!err) } }
    input.addEventListener('change', async () => {
      const file = input.files[0]
      if (!file) return
      if (!/^image\//.test(file.type)) { say('Pick an image file.', true); return }
      if (file.size > 8 * 1024 * 1024) { say('Image is over 8 MB.', true); return }
      say('Uploading ' + file.name + '…')
      const fd = new FormData()
      fd.append('file', file, file.name || 'art.png')
      try {
        const res = await fetch(input.dataset.upload || '/portal/forum/upload', { method: 'POST', body: fd })
        const j = await res.json()
        if (!res.ok || !j.url) throw new Error(j.error || res.status)
        if (target) target.value = j.url
        say('Uploaded — save the server to apply.')
      } catch (err) {
        say('Upload failed: ' + err.message, true)
      }
      input.value = ''
    })
  })

  // ── mission role / ship builders: add / remove rows on the new-mission form
  function wireSpecBuilder(rowsId, addId) {
    const rows = document.getElementById(rowsId)
    const add = document.getElementById(addId)
    if (!rows || !add) return
    add.addEventListener('click', () => {
      const row = rows.firstElementChild.cloneNode(true)
      row.querySelectorAll('input').forEach(i => {
        if (i.type === 'hidden') i.value = 'new'
        else if (i.type === 'number') i.value = '1'
        else i.value = ''
      })
      row.querySelector('.spec-signed')?.remove()
      rows.appendChild(row)
      row.querySelector('input[type="text"]')?.focus()
    })
    rows.addEventListener('click', e => {
      const b = e.target.closest('[data-role-remove]')
      if (b && rows.children.length > 1) b.closest('.role-row').remove()
    })
  }
  wireSpecBuilder('role-rows', 'role-add')
  wireSpecBuilder('ship-rows', 'ship-add')

  // ── mission complete: reveal AAR fields once an outcome is picked ─────────
  const aar = document.getElementById('aar-fields')
  if (aar) {
    document.querySelectorAll('input[name="outcome"]').forEach(r =>
      r.addEventListener('change', () => { aar.hidden = false }))
  }

  // ── front page check: "quantum drive calibration" (see src/lib/captcha.js) ─
  // Line the marker up with the ring, then the browser does a short proof of work.
  // Passing unlocks the sign-in and sign-up buttons (the server checks it too).
  const qd = document.getElementById('qd')
  if (qd) {
    const url = qd.dataset.captcha
    const slider = document.getElementById('qd-slider')
    const ring = document.getElementById('qd-ring')
    const stateEl = document.getElementById('qd-state')
    const help = document.getElementById('qd-help')
    const meter = document.getElementById('qd-meter-fill')
    const fresh = document.getElementById('qd-new')
    const actions = document.getElementById('gate-actions')
    const TOLERANCE = 3
    const AIM = 'Slide the marker onto the ring to line up the jump.'
    let challenge = null
    let busy = false
    let done = false

    const setState = (text, kind) => {
      stateEl.textContent = text
      for (const k of ['busy', 'ok', 'bad']) qd.classList.toggle(k, k === kind)
    }
    const setMeter = part => { meter.style.width = Math.round(Math.max(0, Math.min(1, part)) * 100) + '%' }
    const onTarget = () => !!challenge && Math.abs(Number(slider.value) - challenge.target) <= TOLERANCE
    const place = () => {
      qd.style.setProperty('--pos', Number(slider.value) / 100)
      qd.classList.toggle('near', onTarget())
      if (busy || done || !challenge) return
      setState(onTarget() ? 'On the ring' : 'Awaiting input')
      help.textContent = onTarget() ? 'Lined up. Let go to jump.' : AIM
    }

    async function load(note) {
      challenge = null
      busy = false
      slider.disabled = true
      slider.value = 0
      ring.hidden = true
      fresh.hidden = true
      place()
      setMeter(0)
      setState('Plotting route', 'busy')
      try {
        const res = await fetch(url, { cache: 'no-store', credentials: 'same-origin' })
        if (!res.ok) throw new Error('HTTP ' + res.status)
        challenge = await res.json()
      } catch {
        setState('No link', 'bad')
        help.textContent = 'Could not reach the Operations Center. Check your connection, then ask for a new route.'
        fresh.hidden = false
        return
      }
      qd.style.setProperty('--at', challenge.target / 100)
      ring.hidden = false
      slider.disabled = false
      setState('Awaiting input')
      help.textContent = note || AIM
    }

    // Find n with sha256(salt + n) = hash. About a second in a browser.
    async function work(c, progress) {
      const want = new Uint8Array(c.hash.match(/../g).map(h => parseInt(h, 16)))
      const enc = new TextEncoder()
      for (let n = 0; n <= c.max; n++) {
        const got = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(c.salt + n)))
        if (got[0] === want[0] && got[1] === want[1] && got.every((b, i) => b === want[i])) return n
        if (n % 4000 === 0) progress(n / c.max)
      }
      return -1
    }

    async function commit() {
      if (busy || done || !challenge) return
      if (!onTarget()) return
      if (!window.crypto || !crypto.subtle) {
        setState('No secure link', 'bad')
        help.textContent = 'This check needs a secure (https) connection.'
        return
      }
      busy = true
      slider.disabled = true
      const sent = { token: challenge.token, position: Number(slider.value) }
      setState('Spooling', 'busy')
      help.textContent = 'Lined up. Spooling the quantum drive...'
      let out = null
      try {
        sent.number = await work(challenge, setMeter)
        setMeter(1)
        const res = await fetch(url, {
          method: 'POST', credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(sent),
        })
        out = await res.json()
      } catch { /* handled below */ }
      if (out && out.ok) {
        done = true
        qd.classList.add('near')
        setState('Clearance granted', 'ok')
        help.textContent = 'You are cleared. Sign in or create an account below.'
        actions.classList.remove('locked')
        actions.querySelector('a')?.focus()
        return
      }
      const stale = out && ['expired', 'used', 'fast'].includes(out.reason)
      await load(stale ? 'That route went stale. Here is a fresh one.' : 'Calibration failed. Try this new route.')
      if (!stale) setState('Recalibrate', 'bad')
    }

    slider.addEventListener('input', place)
    // "change" comes when the marker is let go (mouse, touch) and on every keyboard step.
    slider.addEventListener('change', () => {
      if (onTarget()) commit()
      else if (!busy && !done && challenge) { setState('Off course', 'bad'); help.textContent = 'Not lined up yet. Put the marker on the ring.' }
    })
    fresh.addEventListener('click', () => load())
    load()
  }
})()
