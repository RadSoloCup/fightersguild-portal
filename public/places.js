// Place suggestions for the event and mission forms: the names the launcher's star map knows
// (places.json, made from the map's own data), so that what is typed here lands as a flag on
// the map. Any other text is still fine: it just shows beside the map and not on it.
(() => {
  const fields = document.querySelectorAll('input[data-places]')
  if (!fields.length) return
  const source = new URL('places.json', document.currentScript.src)
  let asked = false
  async function load() {
    if (asked) return
    asked = true
    try {
      const res = await fetch(source)
      if (!res.ok) return
      const names = await res.json()
      if (!Array.isArray(names)) return
      const list = document.createElement('datalist')
      list.id = 'fg-places'
      for (const name of names) {
        if (typeof name !== 'string') continue
        const option = document.createElement('option')
        option.value = name
        list.append(option)
      }
      document.body.append(list)
      for (const field of fields) field.setAttribute('list', list.id)
    } catch { /* no suggestions, the field still works */ }
  }
  // Only once someone goes to the field: the list is not small.
  for (const field of fields) field.addEventListener('focus', load, { once: true })
})()
