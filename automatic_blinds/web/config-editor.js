const entities = {
  enabledStatus:'input_boolean', sunStatus:'sun', temperature:'sensor',
  dayNightScene:'input_boolean', daySceneHour:'input_datetime',
  nightSceneHour:'input_datetime', weather:'weather',
}
const required = new Set(['sunStatus','dayNightScene','daySceneHour','nightSceneHour'])
const solarDefaults = {
  azimuthDirection:180, azimuthMinOffset:-45, azimuthMaxOffset:45,
  elevationMin:0, elevationMax:90,
}
const blankBlind = () => ({name:'', entityId:''})
const blankZone = () => ({name:'', enabled:true, blinds:[blankBlind()]})
const blankConfig = () => ({settings:{}, entities:{sunStatus:'sun.sun'}, zones:[blankZone()]})
const same = (left,right) => left === right || JSON.stringify(left) === JSON.stringify(right)

export function createConfigEditor(root,{t,escape,icon,save,openMap}) {
  let saved
  let draft
  let dirty = false
  let locked = false
  let locale

  const field = (path, label, value, options = '') => `<label class="editor-field">${escape(t(label))}
    <input data-path="${path}" value="${escape(value ?? '')}" ${options}></label>`
  const number = (path, label, value, required = false) =>
    field(path,label,value,`type="number" step="any" ${required ? 'required' : ''}`)
  const check = (path,label,checked) => `<label class="editor-check">
    <input data-path="${path}" type="checkbox" ${checked ? 'checked' : ''}>${escape(t(label))}</label>`
  const action = (name,label,symbol,path = '') => `<button type="button" data-edit="${name}" data-item="${path}">
    ${icon(symbol)}${escape(t(label))}</button>`
  const title = (label,symbol) => `<h2>${icon(symbol)}${escape(t(label))}</h2>`

  function render(focus) {
    if (!draft) return
    root.innerHTML = `<form id="config-form">
      <fieldset class="editor-sections" ${locked ? 'disabled' : ''}>
        <section class="panel">${title('automationSettings','configuration')}
          <div class="editor-grid">
            ${number('settings.minTemp','minTemp',draft.settings.minTemp)}
            ${check('settings.notAfterSun','notAfterSun',draft.settings.notAfterSun)}
            ${check('settings.notBeforeSun','notBeforeSun',draft.settings.notBeforeSun)}
            ${check('settings.sunCorrectionOnlyAtQuarterHours','sunCorrectionOnlyAtQuarterHours',draft.settings.sunCorrectionOnlyAtQuarterHours !== false)}
            ${check('settings.logging','logging',draft.settings.logging)}
          </div>
        </section>
        <section class="panel">${title('entities','inputs')}
          <div class="editor-grid">${Object.entries(entities).map(([key,domain]) =>
            field('entities.' + key,key,draft.entities[key],
              `placeholder="${domain}.example" pattern="${domain}[.][a-z0-9_]+" ${required.has(key) ? 'required' : ''}`)).join('')}</div>
        </section>
        <section class="panel">
          <div class="zone-head">${title('zones','overview')}${action('addZone','addZone','add')}</div>
          <div class="editor-zones">${draft.zones.map(zoneEditor).join('')}</div>
        </section>
        <div class="panel editor-footer">
          <p class="muted">${escape(t('savePauses'))}</p>
          <div class="actions">
            ${action('reset','resetEdits','history')}
            <button type="submit">${icon('save')}${escape(t('saveConfig'))}</button>
          </div>
        </div>
      </fieldset>
    </form>`
    updateButtons()
    if (focus) root.querySelector(focus)?.focus()
  }

  function zoneEditor(zone,index) {
    const path = 'zones.' + index
    return `<section class="editor-zone">
      <div class="zone-head"><h3>${icon('overview')}${escape(t('zone'))} ${index + 1}</h3>
        <div class="actions">${action('map','zoneMap','compass',path)}
        ${draft.zones.length > 1 ? action('remove','removeZone','trash',path) : ''}</div></div>
      <div class="editor-grid">
        ${field(path + '.name','zoneName',zone.name,'required')}
        ${check(path + '.enabled','enabled',zone.enabled !== false)}
        ${check(path + '.isBedroom','isBedroom',zone.isBedroom)}
        <label class="editor-field">${escape(t('zoneLogging'))}
          <select data-path="${path}.logging">
            ${[['','inheritLogging'],['true','enabled'],['false','disabled']].map(([value,label]) =>
              `<option value="${value}" ${String(zone.logging ?? '') === value ? 'selected' : ''}>${escape(t(label))}</option>`).join('')}
          </select>
        </label>
      </div>
      ${zone.solarMap?.windows.length ? `<p class="muted">${escape(t(zone.solarMap.enabled ? 'mapUsed' : 'mapPreviewOnly'))} · ${zone.solarMap.windows.length} ${escape(t('mapWindowsCount'))}</p>` : ''}
      <div class="editor-solar">
        ${check(path + '.sunConfig','solarSettings',Boolean(zone.sunConfig))}
        ${zone.sunConfig ? `<div class="editor-grid">${Object.keys(solarDefaults).map(key =>
          number(path + '.sunConfig.' + key,key,zone.sunConfig[key],true)).join('')}</div>` : ''}
      </div>
      <div class="zone-head"><h3>${icon('blinds')}${escape(t('blinds'))}</h3>
        ${action('addBlind','addBlind','add',path)}</div>
      <div class="editor-blinds">${zone.blinds.map((blind,i) => {
        const key = path + '.blinds.' + i
        return `<div class="editor-blind">
          <div class="editor-grid">
            ${field(key + '.name','blindName',blind.name,'required')}
            ${field(key + '.entityId','entity',blind.entityId,'required pattern="cover[.][a-z0-9_]+" placeholder="cover.example"')}
            ${field(key + '.deviceType','deviceType',blind.deviceType)}
            ${check(key + '.positionInversed','positionInversed',blind.positionInversed)}
            ${check(key + '.hasDayNightStripes','hasDayNightStripes',blind.hasDayNightStripes)}
          </div>
          ${zone.blinds.length > 1 ? action('remove','removeBlind','trash',key) : ''}
        </div>`
      }).join('')}</div>
    </section>`
  }

  function locate(path) {
    const keys = path.split('.')
    const key = keys.pop()
    return [keys.reduce((value,part) => value[part],draft),key]
  }

  function updateButtons() {
    root.querySelector('[data-edit="reset"]').disabled = !dirty
    root.querySelector('[type="submit"]').disabled = Boolean(saved) && !dirty
  }

  root.addEventListener('input',event => {
    const input = event.target
    const path = input.dataset.path
    if (!path) return
    const [parent,key] = locate(path)
    if (key === 'sunConfig') {
      if (input.checked) parent[key] = {...solarDefaults}
      else delete parent[key]
      dirty = true
      render(`[data-path="${path}"]`)
      return
    }
    const value = input.type === 'checkbox' ? input.checked :
      input.type === 'number' && input.value !== '' ? input.valueAsNumber :
      input.tagName === 'SELECT' && input.value !== '' ? input.value === 'true' : input.value
    if (value === '') delete parent[key]
    else parent[key] = value
    dirty = true
    updateButtons()
  })

  root.addEventListener('click',event => {
    const control = event.target.closest('[data-edit]')
    if (!control || locked) return
    const {edit,item} = control.dataset
    let focus
    if (edit === 'addZone') {
      draft.zones.push(blankZone())
      focus = `[data-path="zones.${draft.zones.length - 1}.name"]`
    } else if (edit === 'addBlind') {
      const [zones,index] = locate(item)
      const blinds = zones[index].blinds
      blinds.push(blankBlind())
      focus = `[data-path="${item}.blinds.${blinds.length - 1}.name"]`
    } else if (edit === 'remove') {
      const [items,index] = locate(item)
      items.splice(Number(index),1)
      focus = item.includes('.blinds.') ? `[data-edit="addBlind"][data-item="${item.split('.blinds.')[0]}"]` : '[data-edit="addZone"]'
    } else if (edit === 'map') {
      const [zones,index] = locate(item)
      const zone = zones[index]
      openMap(zone.name || t('zone'),zone.solarMap,map => {
        zone.solarMap = map
        dirty = true
        render(`[data-edit="map"][data-item="${item}"]`)
      })
      return
    } else if (edit === 'reset') {
      draft = structuredClone(saved ?? blankConfig())
      dirty = false
      render('[data-path="settings.minTemp"]')
      return
    }
    dirty = true
    render(focus)
  })

  root.addEventListener('submit',async event => {
    event.preventDefault()
    if (locked) return
    const config = structuredClone(draft)
    const used = new Set(config.zones.flatMap(zone => zone.id === undefined ? [] : [String(zone.id)]))
    let nextId = 1
    for (const zone of config.zones) {
      if (zone.id !== undefined) continue
      while (used.has(String(nextId))) nextId++
      zone.id = nextId++
    }
    await save(config)
  })

  function reset() {
    saved = undefined
    draft = undefined
    dirty = false
  }

  return {
    get dirty() {return dirty},
    reset,
    update(config,language,busy) {
      const changed = !same(saved,config)
      if (!draft || (changed && !dirty)) {
        draft = structuredClone(config ?? blankConfig())
        saved = config
        locked = busy
        locale = language
        render()
      } else if (locked !== busy || locale !== language) {
        locked = busy
        locale = language
        render()
      }
    },
  }
}
