import {createSolarMap} from './solar-map.js'
import {MAX_CONFIG_BYTES} from './solar-grid.js'
import {createConfigEditor} from './config-editor.js'
import {resolveLanguage, translations} from './translations.js'

const view = document.querySelector('#view')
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
let filter = 'all'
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
const mapDialog = document.querySelector('#solar-map')
const mapEditor = createSolarMap(mapDialog,{t,escape,icon})
const mapEnvironment = () => ({
  location:data.location, timeZone:data.timeZone,
  sun:data.inputs[data.config?.entities.sunStatus]?.attributes,
})
const editor = createConfigEditor(editorRoot,{
  t,escape,icon,
  openMap(name,map,onApply) {
    mapEditor.open({name,map,onApply,environment:mapEnvironment()})
  },
  async save(config) {
    const saved = await mutate('config',config,'configurationSaved')
    if (saved) {
      editor.reset()
      render()
    }
    return saved
  },
})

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
  const zones = data.config.zones.map((zone,index) => {
    const decision = summary?.zones[index]
    const rows = zone.blinds.map(blind => {
      const current = livePositions.get(blind.entityId)
      const last = byEntity.get(blind.entityId)
      const meter = current === undefined ? '' : `<meter min="0" max="100" value="${escape(current)}" aria-label="${escape(t('closedness'))}"></meter>`
      return `<article class="blind"><div class="blind-head"><div><h3>${icon('blinds')}${escape(blind.name)}</h3><span class="entity">${escape(blind.entityId)}</span></div>
        ${last ? pill(last.status, last.status === 'manual-lock' ? 'amber' : '') : ''}</div>
        <div class="reading"><span>${escape(t('live'))} <strong>${escape(percent(current))}</strong></span>
        ${meter}<span>${escape(t('target'))} <strong>${escape(percent(last?.target))}</strong></span></div>
        ${last ? `<p class="muted">${escape(last.reason)}</p>` : ''}</article>`
    }).join('')
    return `<section class="panel zone"><div class="zone-head"><h2>${escape(zone.name)}</h2>
      <div class="zone-tools">${zone.solarMap?.windows.length ? button('view-map','zoneMap','compass',`data-zone="${index}"`) : ''}
      ${zone.enabled === false ? pill('disabled') : decision?.shade === true ? pill('shading','amber') : decision?.shade === false ? pill('unshaded') : ''}</div></div>
      ${decision?.reason ? `<p class="muted">${escape(decision.reason)}</p>` : ''}
      ${decision?.sunInWindow ? `<p class="muted">${escape(decision.sunInWindow)}</p>` : ''}
      <div class="blinds">${rows}</div></section>`
  }).join('')
  return `<section class="panel control"><div><div class="control-title">${heading('control')}${pill(data.armed ? 'active' : 'paused',data.armed ? 'teal' : 'amber')}</div>
    <p class="muted">${escape(t('next'))} · ${escape(date(data.nextEvaluation))}</p></div>
    ${button('arm',data.armed ? 'pause' : 'enable',data.armed ? 'pause' : 'play')}</section>
    ${!['on','off'].includes(scene) ? `<p class="notice">${escape(t('sceneUnavailable'))}</p>` : ''}
    <div class="metrics">${card('scene',t(scene === 'on' ? 'day' : scene === 'off' ? 'night' : 'missing'),scene === 'off' ? 'moon' : 'sun')}
    ${card('sun',solar ? `↔ ${solar.azimuth ?? '—'}°  ↕ ${solar.elevation ?? '—'}°` : '—')}
    ${card('temperature',Number.isFinite(Number(temperature)) ? temperature + ' °C' : temperature ?? '—')}
    ${card('weather',weather ?? '—')}</div>
    <section class="panel">${heading('latest','overview')}${summary ? `<div class="decision"><strong>${escape(t(summary.result))}</strong>
    <span>${escape(date(summary.at))} · ${escape(t(summary.trigger))} · ${escape(t(summary.armed ? 'active' : 'preview'))}</span></div>` : empty('noRuns')}</section>
    <div class="zones">${zones}</div>
    <details class="panel" id="checks"><summary>${icon('clock')}${escape(t('runs'))}</summary>
    ${table(['at','trigger','scene','result'], data.runs.map(run => [
      escape(date(run.at)),escape(t(run.trigger)),escape(t(run.scene)),escape(t(run.result)),
    ]),'noRuns')}</details>`
}

function history() {
  const statuses = ['all','accepted','error','unknown','preview','pending']
  const rows = data.history.filter(entry => filter === 'all' || entry.status === filter).map(entry => [
    escape(date(entry.at)),escape(t(entry.trigger)),
    `${entry.name ? `<strong>${escape(entry.name)}</strong><br>` : ''}<span class="entity">${escape(entry.entityId)}</span>`,
    entry.scene ? escape(t(entry.scene === 'on' ? 'day' : 'night')) : `${escape(percent(entry.previous))} → ${escape(percent(entry.target))}<br>
      <span class="muted">${escape(t('devicePosition'))} ${escape(percent(entry.position))}</span>`,
    pill(entry.status, entry.status === 'accepted' ? 'teal' : entry.status === 'error' || entry.status === 'unknown' ? 'amber' : ''),
    [entry.reason,entry.error].filter(Boolean).map(escape).join('<br>'),
  ])
  return `<section class="panel"><div class="zone-head">${heading('history')}<label>${escape(t('filter'))}
    <select id="filter">${statuses.map(key => `<option value="${key}" ${key === filter ? 'selected' : ''}>${escape(t(key))}</option>`).join('')}</select>
    </label></div>${table(['at','trigger','entity','requested','result','reason'],rows,'noHistory')}</section>`
}

function logs() {
  return `<section class="panel">${heading('logs')}${table(['at','level','source','message'],data.logs.map(log =>
    [escape(date(log.at)),escape(log.level),escape(log.source),escape(log.message)]),'noLogs')}</section>`
}

function render() {
  document.documentElement.lang = language
  languageSelect.value = preference
  languageSelect.querySelector('[value="auto"]').textContent = t('auto')
  languageSelect.setAttribute('aria-label',t('language'))
  for (const button of document.querySelectorAll('[data-tab]')) {
    button.querySelector('span').textContent = t(button.dataset.tab)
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
  if (!data) return
  editorRoot.hidden = tab !== 'configuration'
  if (!editorRoot.hidden) editor.update(data.config,language,busy || readingFile)
  const dropZone = view.querySelector('#backup-drop')
  const focused = view.contains(document.activeElement) ? document.activeElement : null
  const checksOpen = view.querySelector('#checks')?.open
  const scroll = [...view.querySelectorAll('.table-wrap')].map(table => [table.scrollLeft,table.scrollTop])
  view.innerHTML = (data.storageError ? `<p class="notice">${escape(data.storageError)}</p>` : '') +
    {overview,history,logs,configuration}[tab]()
  const replacement = view.querySelector('#backup-drop')
  if (dropZone && replacement && dropZone.dataset.disabled === replacement.dataset.disabled &&
      dropZone.querySelector('#backup-drop-label').textContent === replacement.querySelector('#backup-drop-label').textContent) {
    replacement.replaceWith(dropZone)
  }
  if (checksOpen && view.querySelector('#checks')) view.querySelector('#checks').open = true
  if (focused?.dataset.action) view.querySelector(`[data-action="${focused.dataset.action}"]`)?.focus({preventScroll:true})
  if (focused?.id === 'filter') view.querySelector('#filter')?.focus({preventScroll:true})
  view.querySelectorAll('.table-wrap').forEach((table,index) => {
    if (scroll[index]) [table.scrollLeft,table.scrollTop] = scroll[index]
  })
}

function message(text,error = false) {
  feedback.hidden = !text
  feedback.textContent = text
  feedback.classList.toggle('notice',error)
}

async function refresh() {
  const id = ++requestId
  const response = await fetch('./api/status?config=0',{cache:'no-store'})
  if (!response.ok) throw new Error('HTTP ' + response.status)
  const next = await response.json()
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
  data = next
  if (mapDialog.open) mapEditor.update(mapEnvironment())
  else render()
}

async function mutate(path, payload, success) {
  busy = true
  render()
  try {
    const response = await fetch('./api/' + path,{
      method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(payload),
    })
    if (!response.ok) throw new Error((await response.json()).error ?? 'HTTP ' + response.status)
    try {
      await refresh()
    } catch (error) {
      if (path === 'config') data = {...data, config:payload, armed:false}
      message(t(success) + ' ' + error.message,true)
      return true
    }
    message(t(success))
    return true
  } catch (error) {
    message(error.message,true)
    return false
  } finally {
    busy = false
    render()
  }
}

document.querySelector('#tabs').addEventListener('click',event => {
  const next = event.target.closest('button[data-tab]')?.dataset.tab
  if (!next) return
  tab = next
  render()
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
view.addEventListener('click',event => {
  const action = event.target.closest('button')?.dataset.action
  if (action === 'arm' && (data.armed || confirm(t('enableConfirm')))) {
    void mutate('control',{armed:!data.armed},'saved')
  } else if (action === 'view-map') {
    const zone = data.config.zones[Number(event.target.closest('button').dataset.zone)]
    mapEditor.open({name:zone.name,map:zone.solarMap,environment:mapEnvironment()})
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

view.addEventListener('change',event => {
  if (event.target.id === 'filter') {
    filter = event.target.value
    render()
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
    }
  } catch (error) {
    message(error.message,true)
  } finally {
    setTimeout(poll,5000)
  }
}
mapDialog.addEventListener('close',render)
void poll()
