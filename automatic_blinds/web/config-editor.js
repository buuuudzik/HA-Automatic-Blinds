import {sceneModes, sceneWindows, validSceneSchedule} from "./scene-schedule.js"
import {attachEntityPicker} from './entity-picker.js'
import {EMPTY_MASK} from './solar-grid.js'
import {presetIcon, presetIcons} from './zone-preset.js'
import {appearances, movements, visualAppearance} from './blind-visual.js'

const entities = {
  enabledStatus:'input_boolean', sunStatus:'sun', temperature:'sensor',
  dayNightScene:'input_boolean', daySceneHour:'input_datetime',
  nightSceneHour:'input_datetime', weather:'weather', humidity:'sensor', porchIlluminance:'sensor', windSpeed:'sensor',
}
const roomActions = ['auto','hold','open','close','winter'].map(value => [value,'roomAction-' + value])
const required = new Set(['sunStatus','dayNightScene'])
const solarDefaults = {
  azimuthDirection:180, azimuthMinOffset:-45, azimuthMaxOffset:45,
  elevationMin:0, elevationMax:90,
}
const blankBlind = () => ({name:'', entityId:''})
const blankZone = () => ({name:'', enabled:true, blinds:[]})
const blankConfig = () => ({settings:{daySceneMode:'time',daySceneTime:'07:30',nightSceneMode:'time',nightSceneTime:'21:00'}, entities:{sunStatus:'sun.sun'}, zones:[blankZone()]})
const same = (left,right) => left === right || JSON.stringify(left) === JSON.stringify(right)

export function createConfigEditor(root,{t,escape,icon,save,openMap,zonePreview,paintPreview,loadEntities,simulate}) {
  let saved
  let draft
  let dirty = false
  let locked = false
  let locale
  let environment
  let environmentKey
  let mode = 'list'
  const expanded = new WeakSet()
  let detailZones = new WeakMap()

  const picker = attachEntityPicker(root,{t,escape,load:loadEntities})
  const entityField = (path,label,value,domains,{attributes = '',classes = '',multiple = false} = {}) => {
    const id = 'entity-' + path.replaceAll('.','-')
    return `<div class="editor-field entity-picker">
      <label for="${id}">${escape(t(label))}</label>
      <input id="${id}" data-path="${path}" data-entity-domains="${domains}" data-entity-classes="${classes}"
        ${multiple ? 'data-entity-multiple' : ''} value="${escape(value ?? '')}" ${attributes}
        autocomplete="off" autocapitalize="off" spellcheck="false" role="combobox" aria-autocomplete="list"
        aria-expanded="false" aria-controls="${id}-options">
      <div id="${id}-options" class="entity-options" role="listbox" aria-label="${escape(t('entitySuggestions'))}" hidden></div>
    </div>`
  }

  const field = (path, label, value, options = '') => `<label class="editor-field">${escape(t(label))}
    <input data-path="${path}" value="${escape(value ?? '')}" ${options}></label>`
  const number = (path, label, value, required = false) =>
    field(path,label,value,`type="number" step="any" ${required ? 'required' : ''}`)
  const integer = (path,label,value,min,max,placeholder = '',attributes = '') =>
    field(path,label,value,`type="number" step="1" min="${min}" max="${max}" placeholder="${placeholder}" ${attributes}`)
  const check = (path,label,checked) => `<label class="editor-check">
    <input data-path="${path}" type="checkbox" ${checked ? 'checked' : ''}>${escape(t(label))}</label>`
  const choices = (path,label,options,selected) => `<label class="editor-field">${escape(t(label))}
    <select data-path="${path}">${options.map(([value,key]) =>
      `<option value="${value}" ${value === selected ? 'selected' : ''}>${escape(t(key))}</option>`).join('')}</select></label>`
  const action = (name,label,symbol,path = '') => `<button type="button" data-edit="${name}" data-item="${path}">
    ${icon(symbol)}${escape(t(label))}</button>`
  const title = (label,symbol) => `<h2>${icon(symbol)}${escape(t(label))}</h2>`

  function scheduleFields(scene) {
    const key = scene + 'Scene'
    const mode = draft.settings[key + 'Mode']
    const hours = sceneWindows[scene]
    const time = (suffix,label) => field('settings.' + key + suffix,label,draft.settings[key + suffix],
      `type="time" min="${hours.min}" max="${hours.max}" required`)
    const options = sceneModes.map(value => [value,'sceneMode-' + value])
    if (saved && saved.settings[key + 'Mode'] === undefined) options.unshift(['','sceneMode-legacy'])
    return `<fieldset class="editor-solar">
      <legend>${escape(t(scene))}${mode === undefined ? '' : ' · ' + hours.min + '–' + hours.max}</legend>
      <div class="editor-grid">
        ${choices('settings.' + key + 'Mode','sceneMode',options,mode ?? '')}
        ${mode === 'time' ? time('Time','sceneTime') : ''}
        ${mode === 'window' ? time('Earliest','sceneEarliest') + time('Latest','sceneLatest') : ''}
        ${mode === 'solarOffset' ? choices('settings.' + key + 'SolarEvent','sceneSolarEvent',[
          ['sunrise','sceneSunrise'],['sunset','sceneSunset'],
        ],draft.settings[key + 'SolarEvent']) + integer('settings.' + key + 'OffsetMinutes','sceneOffsetMinutes',
          draft.settings[key + 'OffsetMinutes'],-720,720,'','required') : ''}
        ${mode === undefined ? check('settings.' + (scene === 'day' ? 'notAfterSun' : 'notBeforeSun'),
          scene === 'day' ? 'notAfterSun' : 'notBeforeSun',
          draft.settings[scene === 'day' ? 'notAfterSun' : 'notBeforeSun']) : ''}
      </div>
    </fieldset>`
  }

  function validateScheduleInputs() {
    for (const scene of ['day','night']) {
      const latest = root.querySelector(`[data-path="settings.${scene}SceneLatest"]`)
      latest?.setCustomValidity(validSceneSchedule(draft.settings,scene) ? '' : t('sceneWindowError'))
    }
  }

  function render(focus) {
    if (!draft) return
    picker.close()
    for (const details of root.querySelectorAll('details[data-editor-zone]')) {
      const zone = detailZones.get(details)
      if (!zone) continue
      if (details.open) expanded.add(zone)
      else expanded.delete(zone)
    }
    const toolbar = (heading,saveLabel) => `<div class="panel editor-toolbar">
      ${title(heading,'configuration')}
      <div class="actions">
        ${saved ? action('list','backToZones','close') : ''}
        ${action('reset','resetEdits','history')}
        <button type="submit">${icon('save')}${escape(t(saveLabel))}</button>
      </div>
    </div>`
    if (mode === 'list') {
      root.innerHTML = `<fieldset class="editor-sections" ${locked ? 'disabled' : ''}>
        <section class="panel">
          <div class="zone-head">${title('zones','overview')}<div class="actions">
            ${action('settings','editGeneralSettings','configuration')}
            ${action('bulk','editAllSettings','configuration')}
            ${action('addZone','addZone','add')}
          </div></div>
          <div class="editor-zones">${draft.zones.map((zone,index) => `<div class="editor-zone zone-list-entry">
            <h3>${escape(zone.name)}</h3>
            ${zonePreview(zone,`data-edit="viewZoneMap" data-item="zones.${index}"`)}
            ${action('editZone','editZone','configuration','zones.'+index)}
          </div>`).join('')}</div>
        </section>
      </fieldset>`
    } else {
      root.innerHTML = `<form id="config-form">
        <fieldset class="editor-sections" ${locked ? 'disabled' : ''}>
        ${mode === 'zone' ? `${toolbar(draft.zones[0].id === undefined ? 'addZone' : 'editZone','saveZone')}
          <section class="panel">${zoneEditor(draft.zones[0],0)}</section>` : `${toolbar(mode === 'settings' ? 'editGeneralSettings' : 'editAllSettings','saveConfig')}
        <section class="panel">${title('automationSettings','configuration')}
          <div class="editor-grid">
            ${number('settings.minTemp','minTemp',draft.settings.minTemp)}
            ${check('settings.sunCorrectionOnlyAtQuarterHours','sunCorrectionOnlyAtQuarterHours',draft.settings.sunCorrectionOnlyAtQuarterHours !== false)}
            ${check('settings.widgetsAdminOnly','widgetsAdminOnly',draft.settings.widgetsAdminOnly)}
            ${check('settings.logging','logging',draft.settings.logging)}
            ${choices('settings.sceneGrouping','sceneGrouping',[
              ['limited','sceneGroupingLimited'],['bedroom','sceneGroupingBedroom'],['all','sceneGroupingAll'],
            ],draft.settings.sceneGrouping ?? 'limited')}
            ${(draft.settings.sceneGrouping ?? 'limited') === 'limited' ?
              integer('settings.sceneMaxConcurrent','sceneMaxConcurrent',draft.settings.sceneMaxConcurrent,1,1000,4) : ''}
            ${integer('settings.shadeDelayMinutes','shadeDelayMinutes',draft.settings.shadeDelayMinutes,0,1440,15)}
            ${check('settings.shadeDirectlyOnDay','shadeDirectlyOnDay',draft.settings.shadeDirectlyOnDay)}
            ${integer('settings.porchLuxThreshold','porchLuxThreshold',draft.settings.porchLuxThreshold,1,200000,10000)}
            ${check('settings.usePorchForShading','usePorchForShading',draft.settings.usePorchForShading)}
          </div>
        </section>
        <section class="panel">${title('sceneSchedule','history')}
          <div class="editor-grid">
            ${field('settings.sceneSunElevation','sceneSunElevation',draft.settings.sceneSunElevation,'type="number" min="-90" max="90" step="any" placeholder="0"')}
            ${field('settings.nightSunElevation','nightSunElevation',draft.settings.nightSunElevation,'type="number" min="-90" max="90" step="any"')}
          </div>
          <p class="muted">${escape(t('sceneScheduleHint'))}</p>
          ${scheduleFields('day')}
          ${scheduleFields('night')}
        </section>
        <section class="panel">${title('entities','inputs')}
          <div class="editor-grid">${Object.entries(entities).filter(([key]) =>
            !['daySceneHour','nightSceneHour'].includes(key) || draft.settings[key.replace('Hour','Mode')] === undefined
          ).map(([key,domain]) =>
            entityField('entities.' + key,key,draft.entities[key],domain,{
              attributes:`placeholder="${domain}.example" pattern="${domain}[.][a-z0-9_]+" ${(required.has(key) || key.endsWith('SceneHour')) ? 'required' : ''}`,
              classes:({temperature:'temperature',humidity:'humidity',porchIlluminance:'illuminance',windSpeed:'wind_speed'})[key],
            })).join('')}</div>
        </section>
        ${mode === 'bulk' ? `<section class="panel">
          <div class="zone-head">${title('zones','overview')}${action('addZone','addZone','add')}</div>
          <div class="editor-zones">${draft.zones.map((zone,index) => `<details class="editor-zone" data-editor-zone="${index}" ${expanded.has(zone) ? 'open' : ''}>
            <summary>${escape(zone.name || t('zone') + ' ' + (index+1))}</summary>
            ${zoneEditor(zone,index)}
          </details>`).join('')}</div>
        </section>` : ''}`}
        </fieldset>
      </form>`
    }
    detailZones = new WeakMap()
    for (const details of root.querySelectorAll('details[data-editor-zone]')) {
      detailZones.set(details,draft.zones[Number(details.dataset.editorZone)])
    }
    validateScheduleInputs()
    updateButtons()
    repaintPreviews()
    if (focus) root.querySelector(focus)?.focus()
  }

  function zoneEditor(zone,index) {
    const path = 'zones.' + index
    return `<section class="editor-zone-fields">
      <div class="zone-head"><h3>${icon('overview')}${escape(t('zone'))} ${index + 1}</h3>
        ${mode === 'bulk' && draft.zones.length > 1 ? action('remove','removeZone','trash',path) : ''}</div>
      <div class="editor-grid">
        ${field(path + '.name','zoneName',zone.name,'required')}
        ${check(path + '.enabled','enabled',zone.enabled !== false)}
        ${check(path + '.isBedroom','isBedroom',zone.isBedroom)}
        ${check(path + '.veryLoud','zoneVeryLoud',zone.veryLoud)}
        ${integer(path + '.bedroomDistance','bedroomDistance',zone.isBedroom ? 0 : zone.bedroomDistance,0,1000,1,zone.isBedroom ? 'disabled' : '')}
        ${integer(path + '.shadeDelayMinutes','zoneShadeDelayMinutes',zone.shadeDelayMinutes,0,1440)}
        ${choices(path + '.behaviour','zoneBehaviour',[
          ['fast','behaviourFast'],['normal','behaviourNormal'],['lazy','behaviourLazy'],
        ],zone.behaviour ?? 'fast')}
        <label class="editor-field">${escape(t('zoneLogging'))}
          <select data-path="${path}.logging">
            ${[['','inheritLogging'],['true','enabled'],['false','disabled']].map(([value,label]) =>
              `<option value="${value}" ${String(zone.logging ?? '') === value ? 'selected' : ''}>${escape(t(label))}</option>`).join('')}
          </select>
        </label>
      </div>
      <label class="editor-field zone-notes-field">${escape(t('zoneNotes'))}
        <textarea data-path="${path}.notes" rows="3" maxlength="2000">${escape(zone.notes ?? '')}</textarea>
      </label>
      <fieldset class="editor-solar">
        <legend>${escape(t('shadeDegrees'))}</legend>
        <div class="editor-grid shade-level-fields">
          ${[['shadeLow',1,30],['shadeMedium',2,65],['shadeHigh',3,100]].map(([key,level,placeholder]) =>
            `<div class="shade-level-field schedule-level-${level}">${integer(path + '.' + key,key,zone[key],1,100,placeholder)}</div>`).join('')}
        </div>
        <p class="muted">${escape(t('shadeDegreesHint'))}</p>
      </fieldset>
      <fieldset class="editor-solar">
        <legend>${escape(t('zoneWeatherSettings'))}</legend>
        <div class="editor-grid">
          ${integer(path + '.cloudMax','cloudMax',zone.cloudMax,0,100)}
          ${integer(path + '.brightnessMin','zoneBrightnessMin',zone.brightnessMin,0,200000)}
          ${field(path + '.temperatureMin','zoneTemperatureMin',zone.temperatureMin,'type="number" min="-50" max="60" step="any"')}
          ${field(path + '.windMax','zoneWindMax',zone.windMax,`type="number" min="1" max="300" step="any" ${zone.outdoor ? 'required' : ''}`)}
          ${check(path + '.outdoor','zoneOutdoor',zone.outdoor)}
          ${zone.outdoor ? choices(path + '.windRetract','zoneWindRetract',[
            ['open','zoneRetractOpen'],['closed','zoneRetractClosed'],
          ],zone.windRetract ?? 'open') : ''}
        </div>
        ${zone.outdoor ? `<p class="muted">${escape(t('zoneWindHint'))}</p>` : ''}
      </fieldset>
      <fieldset class="editor-solar">
        <legend>${escape(t('roomRules'))}</legend>
        <div class="editor-grid">
          ${entityField(path + '.presenceSensors','presenceSensors',(zone.presenceSensors ?? (zone.presenceSensor ? [zone.presenceSensor] : [])).join(', '),'binary_sensor input_boolean person device_tracker',{
            multiple:true,classes:'occupancy presence motion',
          })}
          ${entityField(path + '.invertedPresenceSensors','invertedPresenceSensors',zone.invertedPresenceSensors?.join(', '),'binary_sensor input_boolean person device_tracker',{
            multiple:true,classes:'occupancy presence motion',
          })}
          ${integer(path + '.presenceMinutes','presenceMinutes',zone.presenceMinutes,0,1440,0)}
          ${integer(path + '.absenceMinutes','absenceMinutes',zone.absenceMinutes,0,1440,0)}
          ${entityField(path + '.indoorTemperature','indoorTemperature',zone.indoorTemperature,'sensor',{
            attributes:'pattern="sensor[.][a-z0-9_]+" placeholder="sensor.room_temperature"',classes:'temperature',
          })}
          ${choices(path + '.whenPresent','whenPresent',roomActions,zone.whenPresent ?? 'auto')}
          ${choices(path + '.whenAbsent','whenAbsent',roomActions,zone.whenAbsent ?? 'auto')}
          ${field(path + '.winterOutdoorMax','winterOutdoorMax',zone.winterOutdoorMax,'type="number" min="-50" max="60" step="0.1" placeholder="10"')}
          ${field(path + '.winterIndoorTarget','winterIndoorTarget',zone.winterIndoorTarget,'type="number" min="-50" max="60" step="0.1" placeholder="21"')}
        </div>
      </fieldset>
      <fieldset class="editor-solar" data-diagnostics>
        <legend>${escape(t('decisionDiagnostics'))}</legend>
        <p class="muted">${escape(t('decisionDiagnosticsHint'))}</p>
        ${action('inspect','inspectConditions','weather',path)}
        <details>
          <summary>${escape(t('simulation'))}</summary>
          <div class="editor-grid">
            ${[['temperature','temperature','°C',-100,100],['cloud','cloudCoverage','%',0,100],
              ['lux','porchIlluminance','lx',0,1000000],['wind','windSpeed','km/h',0,500]]
              .map(([key,label,unit,min,max]) => `<label class="editor-field">${escape(t(label))} (${unit})
                <input data-override="${key}" type="number" step="any" min="${min}" max="${max}"></label>`).join('')}
            ${[['scene','scene',['day','night']],['condition','weather',['sunny','partlycloudy','cloudy','rainy']],
              ['lightOverride','lightStability',['bright','dim','variable','settling','missing']]]
              .map(([key,label,options]) => `<label class="editor-field">${escape(t(label))}
                <select data-override="${key}"><option value="">${escape(t('live'))}</option>
                  ${options.map(option => `<option value="${option}">${escape(t(key === 'lightOverride' ? 'light-' + option : option))}</option>`).join('')}
                </select></label>`).join('')}
          </div>
          ${action('simulate','runSimulation','weather',path)}
        </details>
        <div data-diagnostics-output aria-live="polite"></div>
      </fieldset>
      <fieldset class="editor-solar">
        <legend>${escape(t('contactProtection'))}</legend>
        ${entityField(path + '.contactSensors','zoneContactSensors',zone.contactSensors?.join(', '),'binary_sensor',{
          attributes:'placeholder="binary_sensor.door, binary_sensor.window"',multiple:true,classes:'door window opening garage_door',
        })}
        ${check(path + '.allowCloseAfterTwoHours','allowCloseAfterTwoHours',zone.allowCloseAfterTwoHours)}
        <p class="muted">${escape(t('contactRuleHint'))}</p>
      </fieldset>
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
            ${entityField(key + '.entityId','entity',blind.entityId,'cover',{
              attributes:'required pattern="cover[.][a-z0-9_]+" placeholder="cover.example"',
            })}
            ${field(key + '.deviceType','deviceType',blind.deviceType)}
            ${integer(key + '.travelSeconds','travelSeconds',blind.travelSeconds,1,3600,30)}
            ${check(key + '.veryLoud','blindVeryLoud',blind.veryLoud)}
            ${choices(key + '.appearance','appearance',[['','appearance-auto'],...appearances.map(value => [value,'appearance-' + value])],blind.appearance ?? '')}
            ${choices(key + '.movement','movement',movements.map(value => [value,'movement-' + value]),blind.movement ?? 'top')}
            ${check(key + '.positionInversed','positionInversed',blind.positionInversed)}
            ${check(key + '.hasDayNightStripes','hasDayNightStripes',blind.hasDayNightStripes)}
            ${check(key + '.useShadeLevels','useShadeLevels',blind.useShadeLevels)}
            ${entityField(key + '.contactSensors','blindContactSensors',blind.contactSensors?.join(', '),'binary_sensor',{
              attributes:'placeholder="binary_sensor.door"',multiple:true,classes:'door window opening garage_door',
            })}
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
    const buttons = index === undefined ? root.querySelectorAll('[data-edit="map"],[data-edit="viewZoneMap"]') :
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
    const resetButton = root.querySelector('[data-edit="reset"]')
    const submit = root.querySelector('[type="submit"]')
    if (resetButton) resetButton.disabled = !dirty
    if (submit) submit.disabled = Boolean(saved) && !dirty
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
    const value = ['contactSensors','presenceSensors','invertedPresenceSensors'].includes(key) ? [...new Set(input.value.trim().split(/[ ,]+/).filter(Boolean))] :
      input.type === 'checkbox' ? input.checked :
      input.type === 'number' && input.value !== '' ? input.valueAsNumber :
      input.tagName === 'SELECT' && key === 'logging' && input.value !== '' ? input.value === 'true' : input.value
    if (key === 'presenceSensors') delete parent.presenceSensor
    if (value === '' || (Array.isArray(value) && !value.length)) delete parent[key]
    else parent[key] = value
    dirty = true
    if (key === 'daySceneMode' || key === 'nightSceneMode') {
      const scene = key.replace('SceneMode','')
      const hours = sceneWindows[scene]
      if (value === 'time') parent[scene + 'SceneTime'] ??= hours.time
      if (value === 'solarOffset') {
        parent[scene + 'SceneSolarEvent'] ??= scene === 'day' ? 'sunrise' : 'sunset'
        parent[scene + 'SceneOffsetMinutes'] ??= 0
      }
      if (value === 'window') {
        parent[scene + 'SceneEarliest'] ??= hours.earliest
        parent[scene + 'SceneLatest'] ??= hours.latest
      }
      render(`[data-path="${path}"]`)
      return
    }
    if (path.startsWith('settings.') && input.type === 'time') validateScheduleInputs()
    if (['sceneGrouping','isBedroom','outdoor'].includes(key)) {
      render(`[data-path="${path}"]`)
      return
    }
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

  function start(next,zone) {
    mode = next
    draft = next === 'zone' ? {zones:[structuredClone(zone ?? blankZone())]} : structuredClone(saved ?? blankConfig())
    dirty = next === 'zone' && zone === undefined
  }

  function mayDiscard() {
    return !dirty || confirm(t('discardConfigurationDraft'))
  }

  root.addEventListener('invalid',event => {
    const details = event.target.closest('details[data-editor-zone]')
    if (details) details.open = true
  },true)

  async function inspect(control,item,withOverrides) {
    const panel = control.closest('[data-diagnostics]')
    const output = panel.querySelector('[data-diagnostics-output]')
    const overrides = {}
    if (withOverrides) {
      for (const input of panel.querySelectorAll('[data-override]')) {
        if (!input.reportValidity()) return
        if (input.value !== '') overrides[input.dataset.override] = input.type === 'number' ? input.valueAsNumber : input.value
      }
    }
    const [zones,index] = locate(item)
    control.disabled = true
    output.textContent = t('conditionsLoading')
    try {
      const result = await simulate({zone:structuredClone(zones[index]),overrides,force:withOverrides})
      const {weather} = result
      const label = key => escape(t(key))
      const readings = [['temperature',weather.temperature,'°C'],['cloudCoverage',weather.cloud,'%'],
        ['porchIlluminance',weather.lux,'lx'],['windSpeed',weather.wind,'km/h']]
      output.innerHTML = `<p><strong>${label(withOverrides ? 'simulation' : 'live')}</strong> · ${label(result.scene)} · ${label(result.result)}
        ${result.armed ? '' : ' · ' + label('paused')}</p>
        <p>${weather.condition ? label(weather.condition) + ' · ' : ''}${label('light-' + weather.light.state)}
        · ${readings.map(([key,value,unit]) => label(key) + ' ' + (value === undefined ? '—' : escape(value) + ' ' + unit)).join(' · ')}</p>
        ${result.zones.map(zone => `<div>
          ${zone.room ? `<p>${label(zone.room.presence === 'on' ? 'roomOccupied' : zone.room.presence === 'off' ? 'roomEmpty' : 'presenceUnknown')}
            ${zone.room.temperature !== undefined ? ' · ' + label('indoorTemperature') + ' ' + escape(zone.room.temperature) + ' °C' : ''}
            ${zone.room.reason ? ' · ' + label(zone.room.reason) : ''}
            ${zone.room.until ? ' · ' + escape(new Date(zone.room.until).toLocaleTimeString(locale)) : ''}</p>` : ''}
          <p>${[zone.reason,zone.sunInWindow].filter(Boolean).map(label).join(' · ')}</p>
          <ul>${zone.blinds.map(blind => `<li><strong>${escape(blind.name)}</strong> · ${label(blind.status)}
            · ${label('position')} ${blind.position ?? '—'}% · ${label('target')} ${blind.target ?? '—'}%
            · ${label(blind.reason ?? 'unknown')}</li>`).join('')}</ul>
        </div>`).join('')}`
    } catch (error) {
      output.textContent = t('error') + ' · ' + error.message
    } finally {
      control.disabled = false
    }
  }

  root.addEventListener('click',event => {
    const control = event.target.closest('[data-edit]')
    if (!control || locked) return
    const {edit,item} = control.dataset
    if (edit === 'inspect' || edit === 'simulate') {
      void inspect(control,item,edit === 'simulate')
      return
    }
    let focus
    if (['list','settings','bulk'].includes(edit)) {
      if (!mayDiscard()) return
      start(edit)
      render(edit === 'list' ? '[data-edit="addZone"]' : '[data-path="settings.minTemp"]')
      return
    }
    if (edit === 'editZone' || (edit === 'addZone' && mode === 'list')) {
      const zone = edit === 'editZone' ? draft.zones[Number(item.split('.')[1])] : undefined
      start('zone',zone)
      render('[data-path="zones.0.name"]')
      return
    }
    if (edit === 'addZone') {
      const zone = blankZone()
      draft.zones.push(zone)
      expanded.add(zone)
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
    } else if (edit === 'map' || edit === 'viewZoneMap') {
      const [zones,index] = locate(item)
      const zone = zones[index]
      openMap(zone.name || t('zone'),zone,edit === 'viewZoneMap' ? undefined : map => {
        zone.solarMap = map
        dirty = true
        render(`[data-edit="map"][data-item="${item}"]`)
      })
      return
    } else if (edit === 'reset') {
      if (mode === 'zone') {
        const id = draft.zones[0].id
        const original = saved?.zones.find(zone => id !== undefined && String(zone.id) === String(id))
        start(original ? 'zone' : id === undefined ? 'zone' : 'list',original)
        render('[data-path="zones.0.name"]')
      } else {
        start(mode)
        render('[data-path="settings.minTemp"]')
      }
      return
    }
    dirty = true
    render(focus)
  })

  root.addEventListener('submit',async event => {
    event.preventDefault()
    if (locked) return
    if (mode === 'zone') {
      await save(structuredClone(draft.zones[0]),'zone')
      return
    }
    if (mode === 'settings') {
      const {settings,entities} = draft
      await save(structuredClone({settings,entities}),'settings')
      return
    }
    const config = structuredClone(draft)
    const used = new Set(config.zones.flatMap(zone => zone.id === undefined ? [] : [String(zone.id)]))
    let nextId = 1
    for (const zone of config.zones) {
      if (zone.id !== undefined) continue
      while (used.has(String(nextId))) nextId++
      zone.id = nextId++
    }
    await save(config,'full')
  })

  function reset() {
    saved = undefined
    draft = undefined
    dirty = false
    mode = 'list'
  }

  return {
    get dirty() {return dirty},
    refreshEntities:picker.refresh,
    reset,
    applyPreparedPhoto(zoneId,windowIndex,image) {
      if (!draft || locked) return false
      const current = draft.zones.find(zone => zone.id !== undefined && String(zone.id) === zoneId)
      const selected = current ?? saved?.zones.find(zone => String(zone.id) === zoneId)
      if (!selected || (mode === 'bulk' && !current) || (windowIndex >= 0 && !selected.solarMap?.windows[windowIndex]) ||
          (windowIndex === -1 && selected.solarMap?.windows.length >= 12)) return false
      if (mode === 'list' || mode === 'settings' || (mode === 'zone' && !current)) {
        if (!mayDiscard()) return false
        start('zone',selected)
      }
      const zone = mode === 'zone' ? draft.zones[0] : selected
      if (mode === 'bulk') expanded.add(zone)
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
      saved = config
      if (!draft) {
        start(config ? 'list' : 'bulk')
        locked = busy
        locale = language
        render()
      } else if (changed && !dirty) {
        if (mode === 'zone') {
          const id = draft.zones[0].id
          const zone = config?.zones.find(zone => String(zone.id) === String(id))
          start(zone ? 'zone' : config ? 'list' : 'bulk',zone)
        } else start(config ? mode : 'bulk')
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
