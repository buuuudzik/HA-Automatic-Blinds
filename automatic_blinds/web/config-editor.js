import {EMPTY_MASK} from './solar-grid.js'
import {presetIcon, presetIcons} from './zone-preset.js'
import {appearances, movements, visualAppearance} from './blind-visual.js'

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
const blankZone = () => ({name:'', enabled:true, blinds:[]})
const blankConfig = () => ({settings:{}, entities:{sunStatus:'sun.sun'}, zones:[blankZone()]})
const same = (left,right) => left === right || JSON.stringify(left) === JSON.stringify(right)

export function createConfigEditor(root,{t,escape,icon,save,openMap,zonePreview,paintPreview}) {
  let saved
  let draft
  let dirty = false
  let locked = false
  let locale
  let environment
  let environmentKey

  const field = (path, label, value, options = '') => `<label class="editor-field">${escape(t(label))}
    <input data-path="${path}" value="${escape(value ?? '')}" ${options}></label>`
  const number = (path, label, value, required = false) =>
    field(path,label,value,`type="number" step="any" ${required ? 'required' : ''}`)
  const check = (path,label,checked) => `<label class="editor-check">
    <input data-path="${path}" type="checkbox" ${checked ? 'checked' : ''}>${escape(t(label))}</label>`
  const choices = (path,label,options,selected) => `<label class="editor-field">${escape(t(label))}
    <select data-path="${path}">${options.map(([value,key]) =>
      `<option value="${value}" ${value === selected ? 'selected' : ''}>${escape(t(key))}</option>`).join('')}</select></label>`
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
    repaintPreviews()
    if (focus) root.querySelector(focus)?.focus()
  }

  function zoneEditor(zone,index) {
    const path = 'zones.' + index
    return `<section class="editor-zone">
      <div class="zone-head"><h3>${icon('overview')}${escape(t('zone'))} ${index + 1}</h3>
        ${draft.zones.length > 1 ? action('remove','removeZone','trash',path) : ''}</div>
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
      <div class="editor-solar">
        ${check(path + '.manualPreset','zonePreset',Boolean(zone.manualPreset))}
        ${zone.manualPreset ? `<div class="editor-grid">
          ${field(path + '.manualPreset.name','zonePresetName',zone.manualPreset.name,'required maxlength="60"')}
          ${field(path + '.manualPreset.closedness','zonePresetClosedness',zone.manualPreset.closedness,'type="number" min="1" max="99" step="1" required')}
          <div class="preset-icon-field">
            ${choices(path + '.manualPreset.icon','zonePresetIcon',
              Object.keys(presetIcons).map(value => [value,'preset-icon-' + value]),presetIcon(zone.manualPreset))}
            <span data-preset-icon="${path}" aria-hidden="true">${icon(presetIcon(zone.manualPreset))}</span>
          </div>
        </div>` : ''}
      </div>
      ${zone.solarMap?.windows.length ? `<p class="muted">${escape(t(zone.solarMap.enabled ? 'mapUsed' : 'mapPreviewOnly'))} · ${zone.solarMap.windows.length} ${escape(t('mapWindowsCount'))}</p>` : ''}
      <div class="editor-solar">
        ${zonePreview(zone,`data-edit="map" data-item="${path}"`)}
        ${check(path + '.sunConfig','solarSettings',Boolean(zone.sunConfig))}
        ${zone.sunConfig ? `<div class="editor-grid">${Object.keys(solarDefaults).map(key =>
          number(path + '.sunConfig.' + key,key,zone.sunConfig[key],true)).join('')}</div>` : ''}
      </div>
      <div class="zone-head"><h3>${icon('blinds')}${escape(t('blinds'))}</h3>
        ${action('addBlind','addBlind','add',path)}</div>
      ${zone.blinds.length ? '' : `<p class="muted">${escape(t('zoneNoBlinds'))}</p>`}
      <div class="editor-blinds">${zone.blinds.map((blind,i) => {
        const key = path + '.blinds.' + i
        return `<div class="editor-blind">
          <div class="editor-grid">
            ${field(key + '.name','blindName',blind.name,'required')}
            ${field(key + '.entityId','entity',blind.entityId,'required pattern="cover[.][a-z0-9_]+" placeholder="cover.example"')}
            ${field(key + '.deviceType','deviceType',blind.deviceType)}
            ${choices(key + '.appearance','appearance',[['','appearance-auto'],...appearances.map(value => [value,'appearance-' + value])],blind.appearance ?? '')}
            ${choices(key + '.movement','movement',movements.map(value => [value,'movement-' + value]),blind.movement ?? 'top')}
            ${check(key + '.positionInversed','positionInversed',blind.positionInversed)}
            ${check(key + '.hasDayNightStripes','hasDayNightStripes',blind.hasDayNightStripes)}
          </div>
          <div class="editor-blind-preview">
            <blind-visual data-blind-preview="${key}" aria-label="${escape(t('widgetPreview'))}" role="img"
              appearance="${escape(visualAppearance(blind))}" movement="${escape(blind.movement ?? 'top')}" position="58"></blind-visual>
            ${action('remove','removeBlind','trash',key)}
          </div>
        </div>`
      }).join('')}</div>
    </section>`
  }

  function repaintPreviews(index) {
    if (!environment) return
    const buttons = index === undefined ? root.querySelectorAll('[data-edit="map"]') :
      root.querySelectorAll(`[data-edit="map"][data-item="zones.${index}"]`)
    for (const button of buttons) {
      paintPreview(button,draft.zones[Number(button.dataset.item.split('.')[1])],environment)
    }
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
    if (key === 'sunConfig' || key === 'manualPreset') {
      if (input.checked) parent[key] = key === 'sunConfig' ? {...solarDefaults} :
        {name:t('zonePresetDefault'),closedness:50,icon:'blinds'}
      else delete parent[key]
      dirty = true
      render(`[data-path="${path}"]`)
      return
    }
    const value = input.type === 'checkbox' ? input.checked :
      input.type === 'number' && input.value !== '' ? input.valueAsNumber :
      input.tagName === 'SELECT' && key === 'logging' && input.value !== '' ? input.value === 'true' : input.value
    if (value === '') delete parent[key]
    else parent[key] = value
    dirty = true
    updateButtons()
    if (key === 'icon' && path.includes('.manualPreset.')) {
      const preview = root.querySelector(`[data-preset-icon="${path.split('.manualPreset.')[0]}"]`)
      if (preview) preview.innerHTML = icon(presetIcon(parent))
    }
    if (path.includes('.sunConfig.')) repaintPreviews(path.split('.')[1])
    if (['appearance','movement','hasDayNightStripes'].includes(key)) {
      const preview = root.querySelector(`[data-blind-preview="${path.slice(0,path.lastIndexOf('.'))}"]`)
      preview?.setAttribute('appearance',visualAppearance(parent))
      preview?.setAttribute('movement',parent.movement ?? 'top')
    }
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
      openMap(zone.name || t('zone'),zone,map => {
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
    applyPreparedPhoto(zoneId,windowIndex,image) {
      if (!draft || locked) return false
      const zone = draft.zones.find(zone => zone.id !== undefined && String(zone.id) === zoneId)
      if (!zone) return false
      const map = zone.solarMap ?? {enabled:false,windows:[]}
      const background = { image, projection:'circle', rotation:0, crop:{x:.5,y:.5,zoom:1} }
      if (windowIndex === -1) {
        if (map.windows.length >= 12) return false
        map.windows.push({name:t('mapWindow') + ' ' + (map.windows.length + 1),mask:EMPTY_MASK,...background})
      } else {
        const window = map.windows[windowIndex]
        if (!window) return false
        Object.assign(window,background)
      }
      zone.solarMap = map
      dirty = true
      render()
      return true
    },
    update(config,language,busy,nextEnvironment) {
      environment = nextEnvironment
      const nextKey = JSON.stringify(nextEnvironment)
      const environmentChanged = environmentKey !== nextKey
      environmentKey = nextKey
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
      } else if (environmentChanged) {
        repaintPreviews()
      }
    },
  }
}
