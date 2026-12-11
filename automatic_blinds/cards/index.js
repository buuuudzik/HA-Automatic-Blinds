import {presetIcon, presetIcons} from '../web/zone-preset.js'
import {resolveLanguage,translations} from '../web/translations.js'
import {visualAppearance} from '../web/blind-visual.js'
import packageInfo from '../package.json' with {type:'json'}

const clients = new WeakMap()
const statusTimeout = 15000
const statusPollInterval = 5000
const icon = name => `<ha-icon icon="mdi:${name}" aria-hidden="true"></ha-icon>`
const escape = value => String(value ?? '').replace(/[&<>"']/g,char => ({
  '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;',
})[char])

function hasStatusTransport(hass) {
  return typeof hass?.callWS === 'function' || typeof hass?.connection?.sendMessagePromise === 'function'
}

function callStatusTransport(hass,message) {
  return typeof hass.callWS === 'function' ? hass.callWS(message) : hass.connection.sendMessagePromise(message)
}

export async function readWidgetStatus(hass) {
  if (!hasStatusTransport(hass)) throw {code:'missing_hass'}
  if (hass.connection?.connected === false) throw {code:'disconnected'}
  const message = {type:'automatic_blinds/status'}
  let deadline
  try {
    const view = await Promise.race([
      Promise.resolve().then(() => callStatusTransport(hass,message)),
      new Promise((_,reject) => {deadline = setTimeout(() => reject({code:'status_timeout'}),statusTimeout)}),
    ])
    if (!Array.isArray(view?.zones) || (!view.accessDenied &&
        (!view.global || view.zones.some(zone => !Array.isArray(zone?.blinds))))) throw {code:'invalid_status'}
    return view
  } finally {
    clearTimeout(deadline)
  }
}

export function widgetErrorLabel(code) {
  return {
    unknown_command:'widgetSetupRequired', missing_hass:'widgetStatusMissingHost',
    status_timeout:'widgetStatusTimeout', disconnected:'disconnected',
    automatic_blinds_unavailable:'widgetBridgeUnavailable',
  }[code] ?? 'widgetStatusUnavailable'
}

function client(hass) {
  const key = hass.connection ?? hass
  const existing = clients.get(key)
  if (existing) {
    existing.hass = hass
    return existing
  }
  const listeners = new Set()
  let timer, pending, state, error
  const notify = () => listeners.forEach(listener => listener(state,error))
  function publish(next) {
    if (state && next && next.clockAt < state.clockAt) return
    state = next
    error = null
    notify()
  }
  async function refresh() {
    if (pending) return pending
    pending = readWidgetStatus(channel.hass).then(publish).catch(failure => {
      error = failure ?? {code:'invalid_status'}
      if (!['status_timeout','disconnected','automatic_blinds_unavailable'].includes(error.code)) state = undefined
      notify()
    })
      .finally(() => {
        pending = undefined
        clearTimeout(timer)
        if (listeners.size) timer = setTimeout(refresh,statusPollInterval)
      })
    return pending
  }
  const channel = {
    hass,
    subscribe(listener) {
      listeners.add(listener)
      listener(state,error)
      if (listeners.size === 1) void refresh()
      return () => {
        listeners.delete(listener)
        if (!listeners.size) {
          clearTimeout(timer)
          state = undefined
          error = undefined
        }
      }
    },
    publish,
    refresh,
  }
  clients.set(key,channel)
  return channel
}

const scopeButtons = [
  ['enabled','lockAutomation','power'],
  ['day','lockDay','white-balance-sunny'],
  ['night','lockNight','weather-night'],
  ['shade','lockShade','blinds'],
]
const features = {open:1,close:2,position:4,stop:8}
const defaultVent = {closedness:90,icon:'blinds'}
const cardCss = `
  :host {display:block;color:var(--primary-text-color,#182823);--ab-bg:var(--secondary-background-color,#f3f6f3);
    --ab-ink:var(--primary-text-color,#182823);--ab-muted:var(--secondary-text-color,#50645a);
    --ab-line:var(--divider-color,#dce5df);--ab-accent:var(--primary-color,#245e49)}
  ha-card {display:block;background:var(--ha-card-background,var(--card-background-color,#fff));
    border:1px solid var(--ab-line);border-radius:var(--ha-card-border-radius,13px);padding:14px}
  * {box-sizing:border-box} [hidden] {display:none!important}
  header,.row,.actions,.pills,.cover-controls {display:flex;align-items:center;flex-wrap:wrap;gap:6px}
  header,.split {justify-content:space-between}
  h2,h3,p {margin:0} h2 {font-size:1.15rem} h3 {font-size:.92rem}
  header,.group,.zone-list,.covers {margin-bottom:10px}
  button,select {font:inherit;background:var(--card-background-color,#fff);color:var(--ab-ink);
    border:1px solid var(--ab-line);border-radius:7px;padding:4px 7px;min-height:30px}
  button {display:inline-flex;align-items:center;justify-content:center;gap:4px;cursor:pointer}
  button:disabled {opacity:.55;cursor:default}
  button[aria-pressed=true] {border-color:var(--ab-accent);color:var(--ab-accent)}
  button[aria-pressed=false] {color:var(--ab-muted);background:var(--ab-bg)}
  button:focus-visible,select:focus-visible {outline:2px solid var(--ab-accent);outline-offset:2px}
  ha-icon {width:15px;height:15px;--mdc-icon-size:15px}
  ha-icon:empty:not(:defined) {display:none}
  .muted,small {color:var(--ab-muted);font-size:.8rem;overflow-wrap:anywhere}
  .pill {background:var(--ab-bg);border-radius:20px;padding:3px 8px;font-size:.76rem}
  .group,.zone-list,.covers {display:grid;gap:7px}
  .tile {padding:8px;border-radius:8px;background:var(--ab-bg);min-width:0}
  .cover {display:grid;grid-template-columns:clamp(72px,26%,116px) minmax(0,1fr);align-items:center;gap:9px}
  .zone-tile {display:grid;gap:7px}
  .zone-covers {display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,120px),1fr));gap:7px}
  .zone-covers .cover {display:grid;grid-template-columns:minmax(0,1fr);align-content:start;
    gap:4px;background:var(--card-background-color,#fff);border:1px solid var(--ab-line)}
  .zone-covers blind-visual {width:min(100%,116px);margin-inline:auto}
  .widget-conditions {display:flex;flex-wrap:wrap;gap:5px 12px;margin:6px 0 10px}
  .widget-conditions span {display:inline-flex;align-items:center;gap:4px}
  .cover-details {display:grid;gap:4px;min-width:0}
  .cover-controls {grid-column:1 / -1}
  blind-visual {display:block;min-width:0}
  blind-visual canvas {display:block;width:100%;height:auto}
  .warning {color:var(--warning-color,#8a5412);font-size:.83rem;margin-top:8px;overflow-wrap:anywhere}
  .timer {font-variant-numeric:tabular-nums}
  .timer progress {width:100%;height:6px;accent-color:var(--warning-color,#8a5412)}
  .group-top {margin-bottom:8px}
`

const cardSheet = new CSSStyleSheet()
cardSheet.replaceSync(cardCss)

function operation(blind,action,preset) {
  if (['unknown','unavailable'].includes(blind.state)) return null
  const bits = blind.supportedFeatures
  if (action === 'stop') return bits & features.stop ? {service:'stop_cover'} : null
  const canSetPosition = bits & features.position || (bits === undefined && Number.isFinite(blind.position))
  if (action === 'preset') return preset && canSetPosition ?
    {service:'set_cover_position',position:blind.positionInversed ? 100 - preset.closedness : preset.closedness} : null
  if (canSetPosition) {
    const opening = action === 'open'
    return {service:'set_cover_position',position:opening === Boolean(blind.positionInversed) ? 100 : 0}
  }
  return bits & features[action] ? {service:action + '_cover'} : null
}

function moveIcon(blinds,action) {
  if (action === 'stop') return 'stop'
  const directions = new Set(blinds.map(blind => blind.movement ?? 'top'))
  if (directions.size !== 1) return action === 'open' ? 'blinds-open' : 'blinds'
  const [direction] = directions
  const opening = action === 'open'
  if (direction === 'split' || direction === 'center') {
    const expanding = direction === 'split' ? opening : !opening
    return expanding ? 'arrow-expand-horizontal' : 'arrow-collapse-horizontal'
  }
  const closing = {top:'down',bottom:'up',left:'right',right:'left'}
  const reverse = {up:'down',down:'up',left:'right',right:'left'}
  return 'arrow-' + (opening ? reverse[closing[direction]] : closing[direction])
}

class BlindsCard extends HTMLElement {
  #hass
  #config = {}
  #view
  #channel
  #unsubscribe
  #error
  #message
  #busy = false
  #demo = false
  #reason
  #tick
  #hostDeadline
  #offset = 0

  constructor() {
    super()
    this.attachShadow({mode:'open'}).adoptedStyleSheets = [cardSheet]
    this.shadowRoot.addEventListener('click',event => {
      const button = event.target.closest('button[data-action]')
      if (!button || button.disabled) return
      if (button.dataset.action === 'retry') void this.#channel?.refresh()
      else void this.#action(button.dataset)
    })
    this.shadowRoot.addEventListener('change',event => {
      if (event.target.id === 'reason') this.#reason = event.target.value
    })
  }

  get isZone() {return this.localName === 'automatic-blinds-zone'}
  getCardSize() {return this.isZone ? 4 : 3}
  static getStubConfig() {return {}}
  setConfig(config) {
    if (!config || typeof config !== 'object') throw new Error('Invalid Automatic Blinds card configuration.')
    if (this.isZone && !['string','number'].includes(typeof config.zone_id)) {
      throw new Error('Set zone_id using Automatic Blinds → Widgets.')
    }
    this.#config = config
    this.#render()
  }

  set hass(value) {
    if (!value) return
    this.#hass = value
    this.#connect()
  }

  showDemo(view,language) {
    this.#demo = true
    this.#unsubscribe?.()
    this.#unsubscribe = undefined
    this.#channel = undefined
    clearTimeout(this.#hostDeadline)
    this.#config = {...this.#config,language}
    this.#receive(view)
  }

  connectedCallback() {
    // A card created before its module loaded can have its own hass property.
    if (Object.hasOwn(this,'hass')) {
      const hass = this.hass
      delete this.hass
      this.hass = hass
    }
    this.#connect()
    if (!this.#channel && !this.#demo) {
      this.#hostDeadline = setTimeout(() => {
        this.#receive(undefined,{code:'missing_hass'})
      },statusTimeout)
    }
    this.#render()
    this.#tick = setInterval(() => {
      if (!this.#channel) this.#connect()
      this.#updateTimer()
    },1000)
  }

  disconnectedCallback() {
    this.#unsubscribe?.()
    this.#unsubscribe = undefined
    this.#channel = undefined
    clearInterval(this.#tick)
    clearTimeout(this.#hostDeadline)
  }

  #receive(view,error) {
    this.#view = view
    this.#offset = Number.isFinite(view?.clockAt) ? view.clockAt - Date.now() : 0
    this.#error = error
    this.#render()
  }

  #connect() {
    if (!this.isConnected || this.#demo) return
    const hass = hasStatusTransport(this.#hass) ? this.#hass :
      this.ownerDocument?.querySelector('home-assistant')?.hass
    if (!hasStatusTransport(hass)) return
    clearTimeout(this.#hostDeadline)
    const channel = client(hass)
    if (this.#channel !== channel) {
      this.#unsubscribe?.()
      this.#channel = channel
      this.#unsubscribe = channel.subscribe((view,error) => this.#receive(view,error))
    }
  }

  #t(key) {
    const hass = this.#channel?.hass ?? this.#hass
    const language = resolveLanguage(this.#config.language,hass?.locale?.language ?? hass?.language)
    return translations[language][key] ?? key
  }

  #btn(action,key,symbol,attributes = '') {
    return `<button type="button" data-action="${action}" ${attributes}
      ${this.#busy || this.#demo || this.#error ? 'disabled' : ''}>${icon(symbol)}${escape(this.#t(key))}</button>`
  }

  #zone() {
    return this.#view?.zones.find(zone => zone.id === String(this.#config.zone_id))
  }

  #scope(zone) {return this.isZone ? zone?.lock ?? {} : this.#view.global}

  #active(pause) {return pause?.until > Date.now() + this.#offset}

  #locks(zone,controls) {
    if (this.#view.limited) return ''
    const scope = this.#scope(zone)
    const pause = scope.pause
    const chosen = this.#reason ?? pause?.reason ?? 'service'
    const toggles = scopeButtons.map(([feature,label,symbol]) => {
      const enabled = scope[feature] !== false
      return controls ? this.#btn('flag',label,symbol,`data-value="${feature}" aria-pressed="${enabled}"`) :
        `<span class="pill">${icon(symbol)}${escape(this.#t(label))} · ${escape(this.#t(enabled ? 'enabled' : 'disabled'))}</span>`
    }).join('')
    const durations = [[4,'pause4Hours'],[8,'pause8Hours'],[24,'pause1Day']]
      .map(([hours,label]) => this.#btn('timer',label,'timer-outline',`data-value="${hours}"`)).join('')
    return `<section class="group" aria-label="${escape(this.#t(this.isZone ? 'zoneLocks' : 'globalLocks'))}">
      <div class="actions">${toggles}</div>
      ${controls ? `<div class="actions"><label><span class="muted">${escape(this.#t('temporaryPause'))}</span>
        <select id="reason" ${this.#demo || this.#busy ? 'disabled' : ''}>
          ${['service','cleaning','other'].map(reason =>
            `<option value="${reason}" ${reason === chosen ? 'selected' : ''}>${escape(this.#t('pause-' + reason))}</option>`).join('')}
        </select></label>${durations}</div>` : ''}
      ${pause ? `<div class="timer tile" data-until="${pause.until}" data-start="${pause.startedAt}" ${this.#active(pause) ? '' : 'hidden'}>
        <div class="row split"><span>${escape(this.#t('pause-' + pause.reason))} · <strong data-remaining></strong></span>
          ${controls ? this.#btn('timer','resumeLock','play','data-value="0"') : ''}</div>
        <progress max="${pause.until - pause.startedAt}" aria-label="${escape(this.#t('pauseElapsed'))}"></progress></div>` : ''}
    </section>`
  }

  #system(controls) {
    const view = this.#view
    return `${controls ? `<div class="actions group-top">
      ${this.#btn('arm',view.armed ? 'pause' : 'enable',view.armed ? 'pause' : 'play',
        view.automationSwitchAvailable === false ? 'disabled' : '')}
      ${['day','night'].map(scene => this.#btn('scene',scene,scene === 'day' ? 'white-balance-sunny' : 'weather-night',
        `data-value="${scene}" ${!view.connected || !view.scene || view.scene === scene ? 'disabled' : ''}`)).join('')}
    </div>` : ''}${this.#locks(undefined,controls)}
    ${controls ? `<div class="group"><strong>${escape(this.#t('widgetAllSystemBlinds'))}</strong>
      ${this.#coverControls(view.zones.flatMap(zone => zone.blinds),'all')}</div>` : ''}
    ${view.helperEnabled === false ? `<p class="warning">${escape(this.#t(
      view.automationSwitchAvailable === false ? 'widgetSwitchUnavailable' : 'widgetHelperOff'))}</p>` : ''}
    ${view.result ? `<p class="muted">${escape(this.#t(view.result))}</p>` : ''}
    ${view.blockedTransition ? `<p class="warning">${escape(view.blockedTransition)}</p>` : ''}
    <div class="zone-list">${view.zones.map(zone => {
      const paused = this.#active(zone.lock?.pause)
      const blocked = paused || zone.lock?.enabled === false || zone.enabled === false
      return `<article class="tile zone-tile"><div class="row split"><h3>${escape(zone.name)}</h3>
        ${blocked ? `<span class="pill">${escape(this.#t(paused ? 'paused' : 'disabled'))}</span>` : ''}
        ${!zone.blinds.length ? `<span class="muted">${escape(this.#t('zoneNoBlinds'))}</span>` : ''}</div>
        ${zone.blinds.length && controls ? this.#coverControls(zone.blinds,'all',zone) : ''}
        ${zone.blinds.length ? `<div class="zone-covers">${this.#blindTiles(zone.blinds,false,true)}</div>` : ''}
        ${zone.blinds.length && zone.reason ? `<p class="muted">${escape(this.#t(zone.reason))}</p>` : ''}</article>`
    }).join('') || `<p class="muted">${escape(this.#t('widgetNoZones'))}</p>`}</div>`
  }

  #coverControls(blinds,index,zone) {
    const group = index === 'all'
    const preset = group && zone ? zone.manualPreset ?? defaultVent : undefined
    const actions = group && zone && !this.isZone ? ['open','close'] : ['open','stop','close']
    const attributes = `data-cover="${index}"${zone ? ` data-zone-id="${escape(zone.id)}"` : ''}`
    const disabled = action => !this.#view.connected ||
      !blinds.some(blind => operation(blind,action,preset)) ? 'disabled' : ''
    const label = zone && group ? `${this.#t('widgetAllBlinds')} · ${zone.name}` :
      this.#t(group ? 'widgetAllSystemBlinds' : 'widgetManual')
    return `<div class="cover-controls" aria-label="${escape(label)}">
      ${actions.map(action => this.#btn('cover','widget' + action[0].toUpperCase() + action.slice(1),
        moveIcon(blinds,action),`data-value="${action}" ${attributes} ${disabled(action)}`)).join('')}
      ${preset ? `<button type="button" data-action="cover" data-value="preset" ${attributes}
        title="${escape(preset.closedness)}%" ${this.#busy || this.#demo || this.#error ? 'disabled' : disabled('preset')}>
        ${icon(presetIcons[presetIcon(preset)])}${escape(this.isZone && zone.manualPreset ? preset.name : this.#t('widgetVent'))}</button>` : ''}</div>`
  }

  #conditions() {
    const conditions = this.#view?.conditions
    if (!conditions || this.#view.limited) return ''
    const hass = this.#channel?.hass ?? this.#hass
    const locale = resolveLanguage(this.#config.language,hass?.locale?.language ?? hass?.language)
    const number = new Intl.NumberFormat(locale,{maximumFractionDigits:1})
    const weatherState = conditions.condition
      ? hass?.localize?.('component.weather.entity_component._.state.' + conditions.condition) || this.#t(conditions.condition)
      : ''
    const reading = (key,value,unit) => Number.isFinite(value) ? `${this.#t(key)} ${number.format(value)}${unit}` : ''
    const sun = [reading('widgetSunAzimuth',conditions.azimuth,'°'),reading('widgetSunElevation',conditions.elevation,'°')].filter(Boolean)
    const weather = [weatherState,
      reading('temperature',conditions.temperature,' °C'),reading('cloudCoverage',conditions.cloud,'%')].filter(Boolean)
    if (!sun.length && !weather.length) return ''
    return `<div class="widget-conditions muted">
      ${sun.length ? `<span>${icon('white-balance-sunny')}${escape(sun.join(' · '))}</span>` : ''}
      ${weather.length ? `<span>${icon('weather-partly-cloudy')}${escape(weather.join(' · '))}</span>` : ''}
    </div>`
  }

  #zoneView(zone,controls) {
    const global = this.#view.global
    const inherited = global.enabled === false ? this.#t('globalAutomationOff') :
      this.#active(global.pause) ? this.#t('globalTimedPause') :
        scopeButtons.slice(1).filter(([feature]) => global[feature] === false).map(([,label]) => this.#t(label)).join(' · ')
    return `${inherited ? `<p class="warning">${escape(this.#t('inheritedLocks'))} · ${escape(inherited)}</p>` : ''}
      ${zone.blinds.length && zone.reason ? `<p class="muted">${escape(this.#t(zone.reason))}</p>` : ''}
      ${!zone.blinds.length ? `<p class="muted">${escape(this.#t('zoneNoBlinds'))}</p>` : ''}
      ${this.#locks(zone,controls)}${controls && zone.blinds.length ? `<div class="group"><strong>${escape(this.#t('widgetAllBlinds'))}</strong>
        ${this.#coverControls(zone.blinds,'all',zone)}</div>` : ''}
      <div class="covers">${this.#blindTiles(zone.blinds,controls)}</div>`
  }

  #blindTiles(blinds,controls,compact = false) {
    return blinds.map((blind,i) => {
      const position = blind.position === undefined ? '—' : blind.position + '%'
      const target = blind.target === undefined ? '—' : blind.target + '%'
      return `<article class="tile cover">
        <blind-visual role="img" aria-label="${escape(this.#t('closedness') + ' ' + position)}"
          appearance="${escape(visualAppearance(blind))}" movement="${escape(blind.movement ?? 'top')}"
          position="${escape(blind.position)}" target="${escape(blind.target)}"></blind-visual>
        <div class="cover-details"><h3>${escape(blind.name)}</h3>
          <span class="muted">${escape(this.#t('live'))} ${position}${this.#view.limited ? '' : ` · ${escape(this.#t('target'))} ${target}`}</span>
          ${!compact && blind.status ? `<span class="muted">${escape(this.#t(blind.status))}</span>` : ''}
          ${!compact && blind.reason ? `<p class="muted">${escape(this.#t(blind.reason))}</p>` : ''}
        </div>${controls ? this.#coverControls([blind],i) : ''}</article>`
    }).join('')
  }

  #render() {
    const view = this.#view
    const zone = this.#zone()
    const active = this.shadowRoot.activeElement
    const controls = this.#config.controls !== false && !view?.limited
    const defaultTitle = this.isZone ? zone?.name ?? this.#t('widgetZone') : 'Automatic Blinds'
    const message = widgetErrorLabel(this.#error?.code)
    const warning = this.#error ? `<p class="warning" role="status">${escape(this.#t(message))}</p>
      <div class="row"><small>v${escape(packageInfo.version)}</small>
        ${this.#error.message ? `<small>${escape(this.#error.message)}</small>` : ''}
        ${this.#channel ? `<button type="button" data-action="retry">${icon('refresh')}${escape(this.#t('widgetRetry'))}</button>` : ''}
      </div>` : ''
    let contents
    if (view?.accessDenied) {
      contents = `<p class="warning">${escape(this.#t('widgetAdmin'))}</p>`
    } else if (!view) {
      contents = warning ? '' : `<p class="muted" role="status">${escape(this.#t('widgetConnecting'))} <small>v${escape(packageInfo.version)}</small></p>`
    } else if (this.isZone) {
      contents = zone ? this.#zoneView(zone,controls) : `<p class="warning">${escape(this.#t('widgetZoneMissing'))}</p>`
    } else contents = this.#system(controls)
    const activeState = view?.armed && view.global.enabled !== false && !this.#active(view.global.pause)
    this.shadowRoot.innerHTML = `<ha-card><header><h2 title="Automatic Blinds v${escape(packageInfo.version)}">${escape(this.#config.title ?? defaultTitle)}</h2>
      ${view && !view.accessDenied ? `<div class="pills">
        <span class="pill">${escape(this.#t(view.connected ? view.limited ? 'widgetReadOnly' : activeState ? 'active' : 'paused' : 'disconnected'))}</span>
        ${zone?.enabled === false ? `<span class="pill">${escape(this.#t('disabled'))}</span>` : ''}
        ${view.scene ? `<span class="pill">${escape(this.#t(view.scene))}</span>` : ''}</div>` : ''}</header>
      ${warning}${this.#conditions()}${contents}${this.#message ? `<p class="warning" role="status">${escape(this.#message)}</p>` : ''}</ha-card>`
    if (active?.id === 'reason') this.shadowRoot.querySelector('#reason')?.focus({preventScroll:true})
    if (active?.dataset?.action) {
      for (const button of this.shadowRoot.querySelectorAll('button[data-action]')) {
        if (['action','value','cover','zoneId'].every(key => button.dataset[key] === active.dataset[key])) {
          button.focus({preventScroll:true})
          break
        }
      }
    }
    this.#updateTimer()
  }

  #updateTimer() {
    const timer = this.shadowRoot.querySelector('.timer')
    if (!timer) return
    const now = Date.now() + this.#offset
    const until = Number(timer.dataset.until)
    const elapsed = Math.max(0,now - Number(timer.dataset.start))
    const remaining = Math.max(0,Math.ceil((until - now) / 1000))
    timer.hidden = remaining === 0
    timer.querySelector('[data-remaining]').textContent = [
      Math.floor(remaining / 3600), Math.floor(remaining / 60) % 60, remaining % 60,
    ].map(time => String(time).padStart(2,'0')).join(':')
    timer.querySelector('progress').value = elapsed
  }

  async #action({action,value,cover,zoneId}) {
    if (this.#busy || this.#demo || this.#error || !this.#view || this.#config.controls === false) return
    const hass = this.#channel?.hass ?? this.#hass
    if (!hass?.user?.is_admin || this.#view.limited) return
    const zone = this.#zone()
    this.#busy = true
    this.#message = null
    this.#render()
    const control = (action,data) => callStatusTransport(hass,{type:'automatic_blinds/control',action,data})
    try {
      if (action === 'arm' && !this.isZone) {
        if (this.#view.enabledId) {
          if (this.#view.automationSwitchAvailable === false) return
          await hass.callService('input_boolean',this.#view.armed ? 'turn_off' : 'turn_on',{entity_id:this.#view.enabledId})
          await this.#channel.refresh()
        } else this.#channel.publish(await control('arm',{armed:!this.#view.armed}))
      } else if (action === 'scene' && !this.isZone && this.#view.connected &&
          this.#view.sceneId && ['day','night'].includes(value)) {
        await hass.callService('input_boolean',value === 'day' ? 'turn_on' : 'turn_off',{entity_id:this.#view.sceneId})
        await this.#channel.refresh()
      } else if (action === 'flag' || action === 'timer') {
        if (this.isZone && !zone) return
        const scope = this.#scope(zone)
        const change = action === 'flag' ? {feature:value,enabled:scope[value] === false} :
          {hours:Number(value),reason:this.#reason ?? scope.pause?.reason ?? 'service'}
        this.#channel.publish(await control('lock',{zoneId:zone?.id ?? null,...change}))
      } else if (action === 'cover' && this.#view.connected && ['open','stop','close','preset'].includes(value)) {
        const scope = this.isZone ? zone : this.#view.zones.find(item => item.id === zoneId)
        if ((this.isZone || zoneId !== undefined) && !scope) return
        const blinds = scope ? scope.blinds : this.#view.zones.flatMap(item => item.blinds)
        const preset = scope ? scope.manualPreset ?? defaultVent : undefined
        const targets = cover === 'all' ? blinds : blinds.slice(Number(cover),Number(cover) + 1)
        const moves = targets.flatMap(blind => {
          const command = operation(blind,value,preset)
          if (!command) return []
          const {service,position} = command
          return [hass.callService('cover',service,{
            entity_id:blind.entityId,...(position === undefined ? {} : {position}),
          })]
        })
        const outcomes = await Promise.allSettled(moves)
        const failures = outcomes.filter(outcome => outcome.status === 'rejected')
        if (failures.length) throw new Error(failures.map(failure => failure.reason?.message ?? String(failure.reason)).join('; '))
        await this.#channel.refresh()
      }
    } catch (error) {
      this.#message = error.message ?? String(error)
    } finally {
      this.#busy = false
      this.#render()
    }
  }
}

class BlindsSystemCard extends BlindsCard {}
class BlindsZoneCard extends BlindsCard {
  static getStubConfig() {return {zone_id:'living-room'}}
}

for (const [type,tag,name,description] of [
  ['automatic-blinds',BlindsSystemCard,'Automatic Blinds','System overview, scenes and global locks.'],
  ['automatic-blinds-zone',BlindsZoneCard,'Automatic Blinds Zone','Blind positions, manual movements and automation locks for one zone.'],
]) {
  if (!customElements.get(type)) customElements.define(type,tag)
  window.customCards ??= []
  if (!window.customCards.some(card => card.type === type)) window.customCards.push({type,name,description})
}
