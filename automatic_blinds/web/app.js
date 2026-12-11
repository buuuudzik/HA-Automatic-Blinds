import {presetIcon} from './zone-preset.js'
import {solarScheduleView} from './solar-schedule.js'
import {conditionsView} from './conditions-view.js'
import {createWidgetSetup} from './widget-setup.js'
import {createPhotoConverter} from './photo-converter.js'
import {visualAppearance} from './blind-visual.js'
import {createSolarMap, drawZonePreview, solarRangeLabel} from './solar-map.js'
import {MAX_CONFIG_BYTES} from './solar-grid.js'
import {createConfigEditor} from './config-editor.js'
import {resolveLanguage, translations} from './translations.js'

void fetch('./api/version').then(async response => {
  if (!response.ok) return
  const {version} = await response.json()
  if (typeof version !== 'string' || !version) return
  for (const field of document.querySelectorAll('[data-app-version]')) field.textContent = version
}).catch(() => {})

const view = document.querySelector('#view')
const interfaceSettings = document.querySelector('#interface-settings')
const languageSelect = document.querySelector('#language')
const feedback = document.querySelector('#feedback')
const languageKey = 'automatic-blinds-language'
let preference = 'auto'
try {
  const saved = localStorage.getItem(languageKey)
  if (Object.hasOwn(translations,saved)) preference = saved
} catch {}

function panelLanguage() {
  let detected
  try {
    if (window.parent !== window) {
      const parent = window.parent.document
      const hass = parent.querySelector('home-assistant')?.hass
      detected = hass?.locale?.language || hass?.language || parent.documentElement.lang
    }
  } catch {}
  return resolveLanguage(preference,detected)
}

let language = panelLanguage()
let tab = 'overview'
let activityTab = 'history'
const scheduleRange = {from:'10:00',to:'12:00'}
let weatherMonitor, weatherRequest
const JOURNAL_PAGE_SIZE = 25
const journals = Object.fromEntries(['runs','history','logs'].map(key =>
  [key,{page:0,query:'',from:'',to:'',status:'all'}]))
let data
let busy = false
let readingFile = false
let requestId = 0

const t = key => translations[language][key] ?? key
const escape = value => String(value ?? '—').replace(/[&<>"']/g, character => ({
  '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;',
})[character])
const date = value => value ? new Intl.DateTimeFormat(language, {
  timeZone:data.timeZone, dateStyle:'short', timeStyle:'medium',
}).format(new Date(value)) : '—'
const percent = value => value === undefined ? '—' : value + '%'
const pill = (value, tone = '') => `<span class="pill ${tone}">${escape(t(value))}</span>`
const icon = name => `<svg class="icon" aria-hidden="true"><use href="#icon-${name}"></use></svg>`
const button = (action, label, symbol, attributes = '') => `<button type="button" data-action="${action}" ${attributes} ${busy || readingFile ? 'disabled' : ''}>${icon(symbol)}${escape(t(label))}</button>`
const heading = (key, symbol = key) => `<h2>${icon(symbol)}${escape(t(key))}</h2>`
const card = (key,value,symbol = key) => `<article class="metric"><span>${icon(symbol)}${escape(t(key))}</span><strong>${escape(value)}</strong></article>`
const empty = key => `<p class="muted">${escape(t(key))}</p>`
const editorRoot = document.querySelector('#config-editor')
const header = document.querySelector('.top')
new ResizeObserver(() => {
  editorRoot.style.setProperty('--app-header-height',header.offsetHeight+'px')
}).observe(header)
const widgets = createWidgetSetup(document.querySelector('#widgets'),{t,escape,icon,notify:message})
const mapDialog = document.querySelector('#solar-map')
const mapEditor = createSolarMap(mapDialog,{t,escape,icon})
const mapEnvironment = () => {
  const {azimuth,elevation} = data.inputs[data.config?.entities.sunStatus]?.attributes ?? {}
  return {location:data.location,timeZone:data.timeZone,sun:{azimuth,elevation}}
}
const converter = createPhotoConverter(document.querySelector('#photo-converter'),{
  t,escape,icon,
  applyPhoto(zoneId,windowIndex,image) {
    if (!data?.config || busy || readingFile) return false
    editor.update(data.config,language,false,mapEnvironment())
    if (!editor.applyPreparedPhoto(zoneId,windowIndex,image)) return false
    tab = 'configuration'
    render()
    message(t('photoApplied'))
    return true
  },
})
function zonePreview(zone,attributes) {
  return `<button class="zone-preview" type="button" ${attributes}>
    <canvas class="solar-minimap" width="216" height="216" aria-hidden="true"></canvas>
    <span class="zone-preview-text">
      <strong>${icon('compass')}${escape(t('zoneMap'))}</strong>
      <span class="muted" data-range-label>${escape(zonePreviewLabel(zone))}</span>
    </span>
  </button>`
}
function zonePreviewLabel(zone) {
  const range = solarRangeLabel(zone.sunConfig)
  return zone.solarMap?.enabled ? t('combinedMap') :
    range || t(zone.solarMap?.windows.length ? 'mapPreviewOnly' : 'mapNoRange')
}
const editor = createConfigEditor(editorRoot,{
  t,escape,icon,zonePreview,
  async simulate(payload) {
    const response = await fetch('./api/simulate',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload),
    })
    const result = await response.json()
    if (!response.ok) throw new Error(result.error ?? 'HTTP ' + response.status)
    return result
  },
  async loadEntities() {
    const response = await fetch('./api/entities',{cache:'no-store'})
    if (!response.ok) throw new Error('HTTP ' + response.status)
    return response.json()
  },
  paintPreview(button,zone,environment) {
    button.querySelector('[data-range-label]').textContent = zonePreviewLabel(zone)
    drawZonePreview(button.querySelector('canvas'),zone,environment)
  },
  openMap(name,zone,onApply) {
    mapEditor.open({name,map:zone.solarMap,range:zone.sunConfig,onApply,environment:mapEnvironment()})
  },
  async save(value,scope) {
    const path = scope === 'full' ? 'config' : 'config/' + scope
    const saved = await mutate(path,value,scope === 'zone' ? 'zoneSaved' : 'configurationSaved','PUT')
    if (saved) {
      editor.reset()
      render()
    }
    return saved
  },
})

const lockFeatures = [
  ['enabled','lockAutomation','control'], ['day','lockDay','sun'],
  ['night','lockNight','moon'], ['shade','lockShade','blinds'],
]
const lockReasons = ['service','cleaning','other']
const pauseReasons = new Map()
const openPauseMenus = new Set()
const lockKey = index => index === null ? 'global' : 'zone:' + String(data.config.zones[index].id)
let clockOffset = 0

function lockScope(index) {
  if (index === null) return data.locks?.global ?? {}
  return data.locks?.zones.find(entry => entry.id === String(data.config.zones[index]?.id))?.scope ?? {}
}

function pauseActive(pause) {
  return pause?.until > Date.now() + clockOffset
}

function lockPanel(index = null) {
  const scope = lockScope(index)
  const global = lockScope(null)
  const key = lockKey(index)
  const menuOpen = openPauseMenus.has(key)
  const timerId = 'pause-options-' + (index ?? 'global')
  const reason = pauseReasons.get(key) ?? scope.pause?.reason ?? 'service'
  const globalFeatures = lockFeatures.slice(1).filter(([feature]) => global[feature] === false)
    .map(([,label]) => t(label)).join(' · ')
  const globalOff = global.enabled === false
  const inheritedUntil = index !== null && !globalOff && pauseActive(global.pause) ? global.pause.until : undefined
  const inherited = index === null ? '' : globalOff ? t('globalAutomationOff') :
    inheritedUntil ? t('globalTimedPause') : globalFeatures
  const pause = scope.pause
  return `<section class="lock-panel" aria-label="${escape(t(index === null ? 'globalLocks' : 'zoneLocks'))}" data-lock-scope="${index ?? 'global'}">
    <strong class="lock-title">${escape(t(index === null ? 'globalLocks' : 'zoneLocks'))}</strong>
    <div class="lock-toggles">${lockFeatures.map(([feature,label,symbol]) => {
      const enabled = scope[feature] !== false
      return `<button type="button" class="lock-toggle" aria-pressed="${enabled}" data-lock-feature="${feature}"
        ${busy ? 'disabled' : ''}>${icon(symbol)}${escape(t(label))}</button>`
    }).join('')}</div>
    ${inherited ? `<p class="muted lock-inherited" ${inheritedUntil ? `data-inherited-until="${inheritedUntil}"` : ''}>
      ${escape(t('inheritedLocks'))} · <span data-inherited-active>${escape(inherited)}${inheritedUntil ? ` · ${escape(t('pauseEnds'))}
        <time datetime="${new Date(inheritedUntil).toISOString()}">${escape(date(inheritedUntil))}</time>` : ''}</span>
      <span data-inherited-after hidden>${escape(globalFeatures)}</span></p>` : ''}
    <button type="button" class="lock-menu" data-lock-menu aria-controls="${timerId}" aria-expanded="${menuOpen}" ${busy ? 'disabled' : ''}>
      ${icon('pause')}<span>${escape(t(pauseActive(pause) ? 'editPause' : 'setPause'))}</span>${icon('chevron')}
    </button>
    <div class="lock-timer" id="${timerId}" ${menuOpen ? '' : 'hidden'}>
      <label>${escape(t('pauseReason'))}
        <select data-lock-reason ${busy ? 'disabled' : ''}>${lockReasons.map(value =>
          `<option value="${value}" ${value === reason ? 'selected' : ''}>${escape(t('pause-' + value))}</option>`).join('')}</select>
      </label>
      <div class="lock-durations">
        ${[[4,'pause4Hours'],[8,'pause8Hours'],[24,'pause1Day']].map(([hours,label]) =>
          `<button type="button" data-lock-hours="${hours}" ${busy ? 'disabled' : ''}>${escape(t(label))}</button>`).join('')}
      </div>
    </div>
    ${pause ? `<div class="lock-countdown" data-until="${pause.until}" data-start="${pause.startedAt}" ${pauseActive(pause) ? '' : 'hidden'}>
      <div class="zone-head"><span>${icon('clock')}${escape(t('pause-' + pause.reason))} · ${escape(t('pauseEnds'))}
        <time datetime="${escape(new Date(pause.until).toISOString())}">${escape(date(new Date(pause.until)))}</time></span>
        <strong class="lock-remaining"></strong>
        <button type="button" data-lock-hours="0" ${busy ? 'disabled' : ''}>${icon('play')}${escape(t('resumeLock'))}</button>
      </div>
      <progress max="${pause.until - pause.startedAt}" aria-label="${escape(t('pauseElapsed'))}"></progress>
    </div>` : ''}
  </section>`
}

function tickLocks() {
  const now = Date.now() + clockOffset
  for (const label of view.querySelectorAll('[data-inherited-until]')) {
    if (now < Number(label.dataset.inheritedUntil)) continue
    const after = label.querySelector('[data-inherited-after]')
    label.hidden = !after.textContent
    label.querySelector('[data-inherited-active]').hidden = true
    after.hidden = false
  }
  for (const container of view.querySelectorAll('.lock-countdown')) {
    const until = Number(container.dataset.until)
    const start = Number(container.dataset.start)
    container.hidden = now >= until
    container.closest('[data-lock-scope]').querySelector('[data-lock-menu] span').textContent = t(container.hidden ? 'setPause' : 'editPause')
    const total = Math.max(0,Math.ceil((until - now) / 1000))
    container.querySelector('.lock-remaining').textContent = [
      Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60,
    ].map(value => String(value).padStart(2,'0')).join(':')
    container.querySelector('progress').value = Math.max(0,now - start)
  }
}

function table(columns, rows, emptyKey) {
  if (!rows.length) return empty(emptyKey)
  return `<div class="table-wrap"><table><thead><tr>${columns.map(key => `<th scope="col">${escape(t(key))}</th>`).join('')}</tr></thead>
    <tbody>${rows.map(row => `<tr>${row.map(cell => `<td>${cell}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
}

function configuration() {
  const inputs = Object.entries(data.inputs)
  return `<section class="panel">${heading('configuration')}
    <p>${escape(t(data.config ? 'handover' : 'setup'))}</p>
    ${data.config ? `<div class="actions">${button('download','download','download')}</div>` : ''}
    <div id="backup-drop" class="backup-drop" data-disabled="${busy || readingFile}">
      ${button('import','chooseFile','upload','aria-describedby="backup-drop-label"')}
      <span id="backup-drop-label">${escape(t('dropFile'))}</span>
      <input id="config-file" type="file" accept=".json,application/json" hidden>
    </div></section>
    ${inputs.length ? `<section class="panel">${heading('inputs')}${table(['entity','result','position'],
      inputs.map(([id,state]) => [escape(id), escape(state?.state ?? t('missing')), escape(percent(state?.attributes?.current_position))]),
      'noRuns')}</section>` : ''}`
}

function overview() {
  if (!data.config) return configuration()
  const summary = data.summary
  const scene = data.inputs[data.config.entities.dayNightScene]?.state
  const solar = data.inputs[data.config.entities.sunStatus]?.attributes
  const temperature = data.inputs[data.config.entities.temperature]?.state
  const weather = data.inputs[data.config.entities.weather]?.state
  const livePositions = new Map(data.positions.map(blind => [blind.entityId,blind.position]))
  const byEntity = new Map((summary?.zones ?? []).flatMap(zone => zone.blinds).map(blind => [blind.entityId,blind]))
  const holds = new Map(data.shadingHolds?.map(hold => [hold.zoneId,hold]))
  const roomConditions = new Map((data.roomConditions ?? []).map(room => [room.zoneId,room]))
  const zones = data.config.zones.map((zone,index) => {
    const shadeHold = holds.get(String(zone.id))
    const decision = summary?.zones[index]
    const room = roomConditions.get(String(zone.id))
    const protections = (data.contactProtections ?? []).filter(item => item.zoneId === String(zone.id))
    const wind = data.windProtections?.find(item => item.zoneId === String(zone.id))
    const rows = zone.blinds.map(blind => {
      const current = livePositions.get(blind.entityId)
      const last = byEntity.get(blind.entityId)
      const meter = current === undefined ? '' : `<meter min="0" max="100" value="${escape(current)}" aria-label="${escape(t('closedness'))}"></meter>`
      return `<article class="blind"><div class="blind-head"><div><h3>${icon('blinds')}${escape(blind.name)}</h3><span class="entity">${escape(blind.entityId)}</span></div>
        ${last ? pill(last.status, last.status === 'manual-lock' ? 'amber' : '') : ''}</div>
        <div class="blind-visual-row">
          <blind-visual role="img" aria-label="${escape(t('closedness') + ' ' + percent(current))}"
            appearance="${escape(visualAppearance(blind))}" movement="${escape(blind.movement ?? 'top')}"
            position="${escape(current ?? '')}" target="${escape(last?.target ?? '')}"></blind-visual>
          <div class="blind-readings">
            <div class="blind-current"><span class="blind-reading-label">${icon('blinds')}${escape(t('currentClosedness'))}</span>
              <strong class="blind-reading-value">${escape(current === undefined ? t('positionUnavailable') : percent(current))}</strong></div>
            ${meter}
            <div class="blind-target"><span class="blind-reading-label">${icon('target')}${escape(t('automationTarget'))}</span>
              <strong class="blind-reading-value">${escape(last?.target === undefined ? t('noTarget') : percent(last.target))}</strong></div>
          </div>
        </div>
        ${last && !(scene === 'off' && last.status === 'manual-lock' && last.lockedUntil) ?
          `<p class="muted">${escape(t(last.reason))}</p>` : ''}
        ${scene === 'off' && last?.status === 'manual-lock' && last.lockedUntil ? `
          <p class="muted">${escape(t('manualLockUntil'))} <time datetime="${escape(last.lockedUntil)}">${escape(date(last.lockedUntil))}</time></p>
          ${button('resume-night-blind','resumeNightBlind','blinds',
            `data-zone="${index}" data-entity="${escape(blind.entityId)}" ${!data.connected ? 'disabled' : ''}`)}` : ''}</article>`
    }).join('')
    return `<section class="panel zone"><div class="zone-head"><h2>${escape(zone.name)}</h2>
      ${!zone.blinds.length ? pill('zoneNoBlinds') : zone.enabled === false ? pill('disabled') : scene === 'off' ? pill('night') : decision?.shade === true ? pill('shading','amber') : decision?.shade === false ? pill('unshaded') : ''}</div>
      ${room ? `<p class="muted">${(zone.presenceSensors?.length || zone.presenceSensor) ? escape(t(room.presence === 'on' ? 'roomOccupied' : room.presence === 'off' ? 'roomEmpty' : 'presenceUnknown')) : escape(t('indoorTemperature'))}
        ${room.temperature === undefined ? '' : ' · ' + escape(new Intl.NumberFormat(language,{maximumFractionDigits:1}).format(room.temperature)) + ' °C'}
        ${room.reason && room.reason !== 'presenceUnknown' ? ' · ' + escape(t(room.reason)) : ''}</p>` : ''}
      ${protections.length ? `<ul class="notice">${protections.map(item => `<li>${escape(zone.blinds.find(blind => blind.entityId === item.entityId)?.name ?? item.entityId)}
        · ${escape(item.id)} · ${escape(t(item.reason))}${item.until ? ' · ' + escape(date(item.until)) : ''}</li>`).join('')}</ul>` : ''}
      ${wind ? `<p class="notice">${escape(t(wind.reason))}
        ${wind.wind === undefined ? '' : ' · ' + escape(new Intl.NumberFormat(language,{maximumFractionDigits:1}).format(wind.wind)) + ' km/h'}
        · ${escape(t('zoneWindMax'))} ${escape(wind.limit)}</p>` : ''}
      ${zone.notes?.trim() ? `<details class="zone-notes" data-note-zone="${escape(zone.id)}">
        <summary>${escape(t('zoneNotes'))}</summary><p>${escape(zone.notes)}</p></details>` : ''}
      ${zonePreview(zone,`data-action="view-map" data-zone="${index}"`)}
      ${zone.blinds.length && decision?.reason ? `<p class="muted">${escape(t(decision.reason))}</p>` : ''}
      ${shadeHold ? `<p class="muted">${icon('clock')}${shadeHold.until ?
        `${escape(t('shadeNotBefore'))} <time datetime="${new Date(shadeHold.until).toISOString()}">${escape(date(shadeHold.until))}</time>` :
        escape(t('Waiting for the day scene to finish'))}</p>` : ''}
      ${zone.blinds.length && decision?.sunInWindow ? `<p class="muted">${escape(t(decision.sunInWindow))}</p>` : ''}
      ${zone.blinds.length ? `<div class="zone-movement" role="group" aria-label="${escape(t('widgetAllBlinds'))}">
        ${[['open',t('openAll'),'play'],['close',t('closeAll'),'close'],
          ...(zone.manualPreset ? [['preset',zone.manualPreset.name,presetIcon(zone.manualPreset)]] : [])]
          .map(([action,label,symbol]) => `<button type="button" data-action="zone-${action}" data-zone="${index}"
            ${busy || !data.connected ? 'disabled' : ''}>${icon(symbol)}${escape(label)}</button>`).join('')}
      </div>` : ''}
      ${lockPanel(index)}${zone.blinds.length ? `<div class="blinds">${rows}</div>` : ''}</section>`
  }).join('')
  return `<section class="panel control"><div><div class="control-title">${heading('control')}${pill(data.armed ? 'active' : 'paused',data.armed ? 'teal' : 'amber')}</div>
    <p class="muted">${escape(t('next'))} · ${escape(date(data.nextEvaluation))}</p></div>
    ${button('arm',data.armed ? 'pause' : 'enable',data.armed ? 'pause' : 'play',
      data.automationSwitchAvailable === false ? 'disabled' : '')}</section>
    ${data.automationSwitchAvailable === false ? `<p class="notice">${escape(t('widgetSwitchUnavailable'))}</p>` : ''}
    <div class="panel global-controls">${lockPanel()}</div>
    ${!['on','off'].includes(scene) ? `<p class="notice">${escape(t('sceneUnavailable'))}</p>` : ''}
    <div class="metrics">${card('scene',t(scene === 'on' ? 'day' : scene === 'off' ? 'night' : 'missing'),scene === 'off' ? 'moon' : 'sun')}
    ${card('sun',solar ? `↔ ${solar.azimuth ?? '—'}°  ↕ ${solar.elevation ?? '—'}°` : '—')}
    ${card('temperature',Number.isFinite(Number(temperature)) ? temperature + ' °C' : temperature ?? '—')}
    ${card('weather',weather ?? '—')}</div>
    <section class="panel">${heading('latest','overview')}${summary ? `<div class="decision"><strong>${escape(t(summary.result))}</strong>
    <span>${escape(date(summary.at))} · ${escape(t(summary.trigger))} · ${escape(t(summary.armed ? 'active' : 'preview'))}</span></div>
    ${summary.blockedTransition ? `<p class="muted">${escape(summary.blockedTransition)}</p>` : ''}` : empty('noRuns')}
    ${data.sceneQueue?.remaining ? `<p class="muted">${icon('clock')}${escape(t('sceneQueue').replace('{scene}',t(data.sceneQueue.scene))
      .replace('{count}',data.sceneQueue.remaining))}${data.armed && data.connected ?
      ` · ${escape(t('sceneNextGroup'))} <time datetime="${escape(data.sceneQueue.nextAt)}">${escape(date(data.sceneQueue.nextAt))}</time>` : ''}</p>` : ''}</section>
    <div class="zones">${zones}</div>
    <details class="panel" id="checks"><summary>${icon('clock')}${escape(t('runs'))}</summary>
    ${journal('runs')}</details>`
}

const journalColumns = {
  runs:['at','trigger','scene','result'],
  history:['at','trigger','entity','requested','result','reason'],
  logs:['at','level','source','message'],
}
const journalEmpty = {runs:'noRuns',history:'noHistory',logs:'noLogs'}

function journalWords(key,entry) {
  if (key === 'runs') return [entry.trigger,t(entry.trigger),entry.scene,t(entry.scene),entry.result,t(entry.result)]
  if (key === 'logs') return [entry.level,entry.source,entry.message]
  return [entry.trigger,t(entry.trigger),entry.name,entry.entityId,entry.status,t(entry.status),entry.reason,entry.error]
}

function journalRow(key,entry) {
  const at = escape(date(entry.at))
  if (key === 'runs') return [at,escape(t(entry.trigger)),escape(t(entry.scene)),escape(t(entry.result))]
  if (key === 'logs') return [at,escape(entry.level),escape(entry.source),escape(entry.message)]
  return [
    at,escape(t(entry.trigger)),
    `${entry.name ? `<strong>${escape(entry.name)}</strong><br>` : ''}<span class="entity">${escape(entry.entityId)}</span>`,
    entry.scene ? escape(t(entry.scene === 'on' ? 'day' : 'night')) : `${escape(percent(entry.previous))} → ${escape(percent(entry.target))}<br>
      <span class="muted">${escape(t('devicePosition'))} ${escape(percent(entry.position))}</span>`,
    pill(entry.status,entry.status === 'accepted' ? 'teal' : ['error','unknown'].includes(entry.status) ? 'amber' : ''),
    [entry.reason,entry.error].filter(Boolean).map(escape).join('<br>'),
  ]
}

function journalResults(key) {
  const journal = journals[key]
  const words = journal.query.toLocaleLowerCase(language).trim().split(/\s+/).filter(Boolean)
  const dayFormat = journal.from || journal.to ? new Intl.DateTimeFormat('sv-SE',{
    timeZone:data.timeZone,year:'numeric',month:'2-digit',day:'2-digit',
  }) : undefined
  const entries = data[key].filter(entry => {
    if (journal.status !== 'all' && entry.status !== journal.status) return false
    if (dayFormat) {
      const day = dayFormat.format(new Date(entry.at))
      if ((journal.from && day < journal.from) || (journal.to && day > journal.to)) return false
    }
    if (!words.length) return true
    const text = journalWords(key,entry).join(' ').toLocaleLowerCase(language)
    return words.every(word => text.includes(word))
  })
  const pages = Math.max(1,Math.ceil(entries.length / JOURNAL_PAGE_SIZE))
  journal.page = Math.min(journal.page,pages-1)
  const start = journal.page * JOURNAL_PAGE_SIZE
  const rows = entries.slice(start,start+JOURNAL_PAGE_SIZE).map(entry => journalRow(key,entry))
  const emptyKey = words.length || dayFormat || journal.status !== 'all' ? 'journalNoMatches' : journalEmpty[key]
  return `${table(journalColumns[key],rows,emptyKey)}
    <div class="journal-pages" role="group" aria-label="${escape(t('journalPagination'))}">
      <button type="button" data-journal-page="-1" ${journal.page === 0 ? 'disabled' : ''}>${escape(t('journalPrevious'))}</button>
      <span role="status">${escape(t('journalPageCount').replace('{page}',journal.page+1).replace('{pages}',pages).replace('{count}',entries.length))}</span>
      <button type="button" data-journal-page="1" ${journal.page+1 >= pages ? 'disabled' : ''}>${escape(t('journalNext'))}</button>
    </div>`
}

function journal(key) {
  const {query,from,to,status} = journals[key]
  const input = (field,label,type,value) => `<label class="editor-field">${escape(t(label))}
    <input type="${type}" data-journal-field="${field}" value="${escape(value)}"></label>`
  return `<div data-journal="${key}">
    <div class="journal-filters">
      ${input('query','journalSearch','search',query)}
      ${input('from','journalFrom','date',from)}
      ${input('to','journalTo','date',to)}
      ${key === 'history' ? `<label class="editor-field">${escape(t('filter'))}
        <select data-journal-field="status">${['all','accepted','error','unknown','preview','pending'].map(value =>
          `<option value="${value}" ${value === status ? 'selected' : ''}>${escape(t(value))}</option>`).join('')}</select>
      </label>` : ''}
    </div>
    <div data-journal-results>${journalResults(key)}</div>
  </div>`
}

function history() {
  return `<section class="panel">${heading('history')}${journal('history')}</section>`
}

function logs() {
  return `<section class="panel">${heading('logs')}${journal('logs')}</section>`
}

function activity() {
  const tabs = ['history','logs'].map(key => {
    const active = activityTab === key
    return `<button type="button" role="tab" id="activity-${key}" aria-controls="activity-content"
      aria-selected="${active}" tabindex="${active ? 0 : -1}" data-activity-tab="${key}">
      ${icon(key)}${escape(t(key))}</button>`
  }).join('')
  return `<div class="activity-tabs" role="tablist" aria-label="${escape(t('activity'))}">${tabs}</div>
    <div id="activity-content" role="tabpanel" aria-labelledby="activity-${activityTab}">
      ${activityTab === 'history' ? history() : logs()}
    </div>`
}

function showActivity(next) {
  activityTab = next
  render()
  view.querySelector(`[data-activity-tab="${next}"]`)?.focus()
}

function guide() {
  const jump = (tab,label,symbol) => `<button type="button" data-guide-tab="${tab}">${icon(symbol)}${escape(t(label))}</button>`
  return `<section class="panel guide">
    ${heading('guide','logs')}
    <h3>${escape(t('guideStartup'))}</h3>
    <ol class="guide-steps">
      ${['Helpers','Zone','Map','Preview'].map(step => `<li><strong>${escape(t('guide' + step))}</strong>
        <p>${escape(t('guide' + step + 'Text'))}</p></li>`).join('')}
    </ol>
    <div class="actions">${jump('configuration','configuration','configuration')}${jump('photos','photos','compass')}</div>
  </section>
  <section class="panel guide">
    ${heading('guideIdeas','sun')}
    <div class="guide-ideas">
      ${['Office','Winter','Terrace','Clouds'].map(idea => `<article><h3>${escape(t('guide' + idea))}</h3>
        <p>${escape(t('guide' + idea + 'Text'))}</p></article>`).join('')}
    </div>
    <div class="actions">${jump('conditions','conditions','weather')}</div>
  </section>`
}

function render() {
  document.documentElement.lang = language
  languageSelect.value = preference
  languageSelect.querySelector('[value="auto"]').textContent = t('languageAsHomeAssistant')
  document.querySelector('#language-label').textContent = t('interfaceLanguage')
  document.querySelector('#language-hint').textContent = t('languagePreferenceHint')
  document.querySelector('#app-about').hidden = tab !== 'configuration'
  for (const key of ['title','version-label','description','support']) {
    document.querySelector('#about-' + key).textContent = t('about-' + key)
  }
  interfaceSettings.hidden = tab !== 'configuration'
  for (const button of document.querySelectorAll('[data-tab]')) {
    const label = t(button.dataset.tab)
    if (button.dataset.tab === 'guide') {
      button.title = label
      button.setAttribute('aria-label',label)
    } else button.querySelector('span').textContent = label
    button.setAttribute('aria-current',button.dataset.tab === tab ? 'page' : 'false')
  }
  const connection = document.querySelector('#connection')
  const connectionState = data ? data.connected ? 'connected' : 'disconnected' : 'connecting'
  connection.dataset.state = connectionState
  connection.querySelector('.connection-label').textContent = t(connectionState)
  connection.querySelector('use').setAttribute('href', '#icon-' + ({
    connected:'connected', disconnected:'alert', connecting:'clock',
  })[connectionState])
  connection.title = data?.connectionError || t(connectionState)
  document.querySelector('#tabs').setAttribute('aria-label',t('views'))
  if (!data) {
    view.innerHTML = tab === 'guide' ? guide() : ''
    return
  }
  if (tab === 'widgets') widgets.show(language)
  else widgets.hide()
  if (tab === 'photos') converter.show(language,data.config?.zones ?? [],mapEnvironment())
  else converter.hide()
  editorRoot.hidden = tab !== 'configuration'
  if (!editorRoot.hidden) editor.update(data.config,language,busy || readingFile,mapEnvironment())
  const dropZone = view.querySelector('#backup-drop')
  const focused = view.contains(document.activeElement) ? document.activeElement : null
  const openNotes = new Set([...view.querySelectorAll('[data-note-zone][open]')].map(note => note.dataset.noteZone))
  const checksOpen = view.querySelector('#checks')?.open
  const conditionsHistoryOpen = view.querySelector('#conditions-history')?.open
  const scheduleDetailsOpen = view.querySelector('#schedule-details')?.open
  const schedule = tab === 'solarSchedule' ? solarScheduleView(data.config?.zones ?? [],mapEnvironment(),{
    t,escape,language,now:Date.now()+clockOffset,...scheduleRange,
  }) : undefined
  const scroll = [...view.querySelectorAll('.table-wrap')].map(table => [table.scrollLeft,table.scrollTop])
  view.innerHTML = (data.storageError ? `<p class="notice">${escape(data.storageError)}</p>` : '') +
    {overview,activity,configuration,guide,solarSchedule:() => schedule.html,widgets:() => '',photos:() => '',
      conditions:() => conditionsView(weatherMonitor,{t,escape,language,timeZone:data.timeZone})}[tab]()
  const replacement = view.querySelector('#backup-drop')
  if (dropZone && replacement && dropZone.dataset.disabled === replacement.dataset.disabled &&
      dropZone.querySelector('#backup-drop-label').textContent === replacement.querySelector('#backup-drop-label').textContent) {
    replacement.replaceWith(dropZone)
  }
  if (openNotes.size) {
    for (const note of view.querySelectorAll('[data-note-zone]')) note.open = openNotes.has(note.dataset.noteZone)
  }
  if (checksOpen && view.querySelector('#checks')) view.querySelector('#checks').open = true
  if (conditionsHistoryOpen && view.querySelector('#conditions-history')) view.querySelector('#conditions-history').open = true
  if (schedule) {
    schedule.paint(view)
    if (scheduleDetailsOpen && view.querySelector('#schedule-details')) view.querySelector('#schedule-details').open = true
    if (['schedule-from','schedule-to'].includes(focused?.id)) view.querySelector('#' + focused.id)?.focus({preventScroll:true})
  }
  if (focused?.dataset.action) {
    const locator = `[data-action="${focused.dataset.action}"]` +
      (focused.dataset.zone === undefined ? '' : `[data-zone="${focused.dataset.zone}"]`) +
      (focused.dataset.entity === undefined ? '' : `[data-entity="${CSS.escape(focused.dataset.entity)}"]`)
    view.querySelector(locator)?.focus({preventScroll:true})
  }
  if (tab === 'overview' && data.config) {
    const environment = mapEnvironment()
    for (const preview of view.querySelectorAll('.zone-preview')) {
      drawZonePreview(preview.querySelector('canvas'),data.config.zones[Number(preview.dataset.zone)],environment)
    }
  }
  const focusedScope = focused?.closest('[data-lock-scope]')?.dataset.lockScope
  if (focusedScope !== undefined) {
    const scope = view.querySelector(`[data-lock-scope="${focusedScope}"]`)
    const feature = focused.dataset.lockFeature
    const hours = focused.dataset.lockHours
    const selector = feature ? `[data-lock-feature="${feature}"]` :
      hours !== undefined ? `[data-lock-hours="${hours}"]` :
      focused.hasAttribute('data-lock-reason') ? '[data-lock-reason]' : '[data-lock-menu]'
    const next = scope?.querySelector(selector)
    const control = next?.closest('[hidden]') ? scope.querySelector('[data-lock-menu]') : next
    control?.focus({preventScroll:true})
  }
  tickLocks()
  if (focused?.dataset.activityTab) view.querySelector('[aria-selected="true"][data-activity-tab]')?.focus({preventScroll:true})
  const journalField = focused?.dataset.journalField
  if (journalField) {
    const current = view.querySelector(`[data-journal-field="${journalField}"]`)
    current?.focus({preventScroll:true})
    if (journalField === 'query') current?.setSelectionRange(focused.selectionStart,focused.selectionEnd)
  }
  view.querySelectorAll('.table-wrap').forEach((table,index) => {
    if (scroll[index]) [table.scrollLeft,table.scrollTop] = scroll[index]
  })
}

function message(text,error = false) {
  feedback.hidden = !text
  feedback.textContent = text
  feedback.classList.toggle('notice',error)
}

async function refreshConditions() {
  if (weatherRequest) return weatherRequest
  weatherRequest = (async () => {
    let next
    try {
      const response = await fetch('./api/conditions',{cache:'no-store'})
      if (!response.ok) throw new Error('HTTP ' + response.status)
      next = await response.json()
    } catch {
      next = {error:true}
    }
    if (JSON.stringify(weatherMonitor) === JSON.stringify(next)) return
    weatherMonitor = next
    if (tab === 'conditions' && !mapDialog.open) render()
  })().finally(() => {weatherRequest = undefined})
  return weatherRequest
}

async function refresh() {
  const id = ++requestId
  const response = await fetch('./api/status?config=0',{cache:'no-store'})
  if (!response.ok) throw new Error('HTTP ' + response.status)
  const {clockAt,...next} = await response.json()
  if (id !== requestId) return
  if (next.configRevision && data?.configRevision !== next.configRevision) {
    const response = await fetch('./api/config',{cache:'no-store'})
    if (!response.ok) throw new Error('HTTP ' + response.status)
    const snapshot = await response.json()
    if (id !== requestId || snapshot.configRevision !== next.configRevision) return
    next.config = snapshot.config
  } else {
    next.config = next.configRevision ? data.config : null
  }
  const file = view.querySelector('#config-file')
  if (file?.files?.length) return
  clockOffset = clockAt - Date.now()
  const statusKey = ({config,...status}) => JSON.stringify(status)
  if (data && statusKey(data) === statusKey(next)) return
  data = next
  if (mapDialog.open) mapEditor.update(mapEnvironment())
  else render()
}

async function mutate(path, payload, success, method = 'POST') {
  busy = true
  render()
  try {
    const response = await fetch('./api/' + path,{
      method, headers:{'Content-Type':'application/json'}, body:JSON.stringify(payload),
    })
    const result = await response.json()
    if (!response.ok) throw new Error(result.error ? t(result.error) : 'HTTP ' + response.status)
    const notice = typeof success === 'function' ? success(result) : {text:t(success)}
    try {
      await refresh()
    } catch (error) {
      if (path === 'config') data = {...data, config:payload, armed:method === 'PUT' && data.armed}
      message(notice.text + ' ' + error.message,true)
      return true
    }
    message(notice.text,notice.warning)
    return true
  } catch (error) {
    message(error.message,true)
    return false
  } finally {
    busy = false
    render()
  }
}

function showTab(next) {
  tab = next
  render()
  if (tab === 'conditions') void refreshConditions()
}

document.querySelector('#tabs').addEventListener('click',event => {
  const next = event.target.closest('button[data-tab]')?.dataset.tab
  if (next) showTab(next)
})
languageSelect.addEventListener('change',() => {
  preference = languageSelect.value
  try {
    if (preference === 'auto') localStorage.removeItem(languageKey)
    else localStorage.setItem(languageKey,preference)
  } catch {}
  language = panelLanguage()
  render()
})
view.addEventListener('change',event => {
  const {id,value} = event.target
  if (id !== 'schedule-from' && id !== 'schedule-to') return
  scheduleRange[id.slice('schedule-'.length)] = value
  render()
})
view.addEventListener('keydown',event => {
  const current = event.target.dataset.activityTab
  if (!current || !['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return
  event.preventDefault()
  showActivity(event.key === 'Home' ? 'history' : event.key === 'End' ? 'logs' :
    current === 'history' ? 'logs' : 'history')
})
view.addEventListener('click',event => {
  const activityTarget = event.target.closest('[data-activity-tab]')?.dataset.activityTab
  if (activityTarget) {
    showActivity(activityTarget)
    return
  }
  const destination = event.target.closest('[data-guide-tab]')?.dataset.guideTab
  if (destination) {
    showTab(destination)
    document.querySelector(`[data-tab="${destination}"]`)?.focus()
    return
  }
  const page = event.target.closest('[data-journal-page]')
  if (page) {
    const panel = page.closest('[data-journal]')
    const key = panel.dataset.journal
    const direction = Number(page.dataset.journalPage)
    journals[key].page += direction
    panel.querySelector('[data-journal-results]').innerHTML = journalResults(key)
    const buttons = [...panel.querySelectorAll('[data-journal-page]:not(:disabled)')]
    const next = buttons.find(button => Number(button.dataset.journalPage) === direction) ?? buttons[0]
    next?.focus({preventScroll:true})
    return
  }
  const menu = event.target.closest('[data-lock-menu]')
  if (menu) {
    const scope = menu.closest('[data-lock-scope]').dataset.lockScope
    const key = lockKey(scope === 'global' ? null : Number(scope))
    const open = !openPauseMenus.has(key)
    if (open) openPauseMenus.add(key)
    else openPauseMenus.delete(key)
    menu.setAttribute('aria-expanded',String(open))
    document.getElementById(menu.getAttribute('aria-controls')).hidden = !open
    return
  }
  const lock = event.target.closest('button[data-lock-feature],button[data-lock-hours]')
  if (lock) {
    const controls = lock.closest('[data-lock-scope]')
    const scope = controls.dataset.lockScope
    const index = scope === 'global' ? null : Number(scope)
    const zoneId = index === null ? null : String(data.config.zones[index].id)
    const feature = lock.dataset.lockFeature
    const change = feature ? {feature,enabled:lockScope(index)[feature] === false} :
      {hours:Number(lock.dataset.lockHours),reason:controls.querySelector('[data-lock-reason]').value}
    void mutate('locks',{zoneId,...change},() => {
      if (change.hours > 0) openPauseMenus.delete(lockKey(index))
      return {text:t('locksSaved')}
    })
    return
  }
  const action = event.target.closest('button')?.dataset.action
  if (action === 'arm' && (data.armed || confirm(t('enableConfirm')))) {
    void mutate('control',{armed:!data.armed},'saved')
  } else if (['zone-open','zone-close','zone-preset','resume-night-blind'].includes(action)) {
    const control = event.target.closest('button')
    const zone = data.config.zones[Number(control.dataset.zone)]
    if (action === 'resume-night-blind') {
      void mutate('resume-night-blind',{zoneId:String(zone.id),entityId:control.dataset.entity},'nightBlindResumed')
      return
    }
    void mutate('zone-movement',{zoneId:String(zone.id),action:action.slice(5)},({accepted,total,blocked,windBlocked}) => ({
      text:t('zoneMovementResult').replace('{accepted}',accepted).replace('{total}',total) +
        (blocked ? ' · ' + t('contactBlocked') : '') + (windBlocked ? ' · ' + t('windBlocked') : ''),
      warning:accepted !== total,
    }))
  } else if (action === 'view-map') {
    const zone = data.config.zones[Number(event.target.closest('button').dataset.zone)]
    mapEditor.open({name:zone.name,map:zone.solarMap,range:zone.sunConfig,environment:mapEnvironment()})
  } else if (action === 'import') {
    view.querySelector('#config-file').click()
  } else if (action === 'download') {
    const url = URL.createObjectURL(new Blob([JSON.stringify(data.config,null,2) + '\n'],{type:'application/json'}))
    const link = document.createElement('a')
    link.href = url
    link.download = 'automatic-blinds.json'
    link.click()
    setTimeout(() => URL.revokeObjectURL(url),1000)
  }
})
async function importFiles(files) {
  if (busy || readingFile || !files.length) return
  if (files.length !== 1) return message(t('oneFile'),true)
  const [file] = files
  if (file.size > MAX_CONFIG_BYTES) return message(t('largeFile'),true)
  readingFile = true
  render()
  try {
    const value = JSON.parse((await file.text()).replace(/^\uFEFF/, ''))
    if (editor.dirty && !confirm(t('replaceDraft'))) return
    if (await mutate('config',value,'imported')) editor.reset()
  } catch {
    message(t('invalidFile'),true)
  } finally {
    readingFile = false
    render()
  }
}

view.addEventListener('input',event => {
  const field = event.target.dataset.journalField
  if (!field) return
  const panel = event.target.closest('[data-journal]')
  const key = panel.dataset.journal
  journals[key][field] = event.target.value
  journals[key].page = 0
  panel.querySelector('[data-journal-results]').innerHTML = journalResults(key)
})

view.addEventListener('change',event => {
  if (event.target.hasAttribute('data-lock-reason')) {
    const scope = event.target.closest('[data-lock-scope]').dataset.lockScope
    pauseReasons.set(lockKey(scope === 'global' ? null : Number(scope)),event.target.value)
  }
  if (event.target.id === 'config-file') {
    const files = Array.from(event.target.files)
    event.target.value = ''
    void importFiles(files)
  }
})
view.addEventListener('dragover',event => {
  const zone = event.target.closest('#backup-drop')
  if (!zone || !event.dataTransfer.types.includes('Files')) return
  event.preventDefault()
  const enabled = zone.dataset.disabled === 'false'
  event.dataTransfer.dropEffect = enabled ? 'copy' : 'none'
  zone.classList.toggle('dragging',enabled)
})
view.addEventListener('dragleave',event => {
  const zone = event.target.closest('#backup-drop')
  if (zone && !zone.contains(event.relatedTarget)) zone.classList.remove('dragging')
})
view.addEventListener('drop',event => {
  const zone = event.target.closest('#backup-drop')
  if (!zone) return
  event.preventDefault()
  zone.classList.remove('dragging')
  void importFiles(Array.from(event.dataTransfer.files))
})

render()
async function poll() {
  try {
    if (!busy && !readingFile && !view.querySelector('.dragging') && !document.hidden) {
      const detected = panelLanguage()
      if (language !== detected && !mapDialog.open) {
        language = detected
        render()
      }
      await refresh()
      if (tab === 'widgets') await widgets.refresh()
      if (tab === 'conditions') await refreshConditions()
      if (tab === 'configuration' && !mapDialog.open) await editor.refreshEntities()
    }
  } catch (error) {
    message(error.message,true)
  } finally {
    setTimeout(poll,5000)
  }
}
mapDialog.addEventListener('close',render)
setInterval(tickLocks,1000)
void poll()
