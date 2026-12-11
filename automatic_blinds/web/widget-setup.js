import {readWidgetStatus,widgetErrorLabel} from './automatic-blinds-cards.js'

async function request(path,method = 'GET') {
  const response = await fetch('./api/widgets/' + path,{
    method, cache:'no-store',
    ...(method === 'POST' ? {headers:{'Content-Type':'application/json'},body:'{}'} : {}),
  })
  const value = await response.json()
  if (!response.ok) throw new Error(value.error ?? 'HTTP ' + response.status)
  return value
}

export function createWidgetSetup(root,{t,escape,icon,notify}) {
  let language
  let setup
  let setupError
  let connectionResult
  let view
  let zoneId
  let readOnly = false
  let busy = false
  let pendingSetup
  let pendingView

  const button = (action,label,symbol,disabled = false) => `<button type="button" data-widget="${action}"
    ${busy || disabled ? 'disabled' : ''}>${icon(symbol)}${escape(t(label))}</button>`
  const heading = (label,symbol) => `<h2>${icon(symbol)}${escape(t(label))}</h2>`
  const snippet = (key,value) => `<div class="widget-snippet"><pre><code id="widget-${key}">${escape(value)}</code></pre>
    ${button('copy-' + key,'widgetCopy','copy',!value)}</div>`
  const controls = () => readOnly ? '\ncontrols: false' : ''
  const yamlSystem = () => 'type: custom:automatic-blinds' + controls()
  const yamlZone = () => !zoneId ? '' : 'type: custom:automatic-blinds-zone\nzone_id: ' + JSON.stringify(zoneId) + controls()

  function render() {
    const focus = root.contains(document.activeElement) ? document.activeElement : null
    const zones = view?.zones ?? []
    if (!zones.some(zone => zone.id === zoneId)) zoneId = zones[0]?.id
    const configured = setup?.configured
    const stateLabel = {current:'widgetInstallCurrent',outdated:'widgetInstallOutdated',missing:'widgetInstallMissing'}[setup?.state] ?? 'widgetConnecting'
    root.innerHTML = `<section class="panel">${heading('widgets','widgets')}
      <p class="muted">${escape(t('widgetAccessHelp'))}</p>
      <div class="widget-steps">
        <article class="widget-step">
          <h3>${icon('download')}${escape(t('widgetInstall'))}</h3>
          <p class="muted">${escape(t(stateLabel))}</p>
          ${button('install','widgetInstall','download',!setup?.editable)}
        </article>
        <article class="widget-step">
          <h3>${icon('configuration')}${escape(t('widgetEnable'))}</h3>
          ${configured === null ? '' : `<p class="muted">${escape(t(configured ? 'widgetIntegrationOn' : 'widgetIntegrationOff'))}</p>`}
          ${snippet('integration',setup?.entry ?? 'automatic_blinds:')}
          ${button('configure','widgetEnable','add',!setup?.editable || configured !== false || setup.state !== 'current')}
          <p class="muted">${escape(t('widgetRestart'))}</p>
          ${button('test-connection','widgetTestConnection','connected')}
          ${connectionResult ? `<p class="muted" role="status">${escape(t(connectionResult.label))}
            ${connectionResult.detail ? `<small>${escape(connectionResult.detail)}</small>` : ''}</p>` : ''}
        </article>
        <article class="widget-step">
          <h3>${icon('widgets')}${escape(t('widgetResourceTitle'))}</h3>
          <p class="muted">${escape(t('widgetResource'))}</p>
          ${snippet('resource',setup?.resource ?? '')}
          <p class="muted">${escape(t('widgetReplaceResource'))}</p>
        </article>
      </div>
      ${setupError || setup?.configError ? `<p class="notice" role="status">${escape(setupError ?? setup.configError)}</p>` : ''}
    </section>
    <section class="panel">${heading('widgetCards','widgets')}
      <p class="muted">${escape(t('widgetPaste'))}</p>
      <label class="editor-check"><input id="widget-read-only" type="checkbox" ${readOnly ? 'checked' : ''}>${escape(t('widgetReadOnly'))}</label>
      <div class="widget-cards">
        <article class="widget-step">
          <h3>${icon('overview')}${escape(t('widgetSystem'))}</h3>
          ${snippet('system',yamlSystem())}
          ${view ? '<automatic-blinds id="widget-system-preview"></automatic-blinds>' : ''}
        </article>
        <article class="widget-step">
          <h3>${icon('blinds')}${escape(t('widgetZone'))}</h3>
          ${zones.length ? `<label class="editor-field">${escape(t('zone'))}<select id="widget-zone">
            ${zones.map(zone => `<option value="${escape(zone.id)}" ${zone.id === zoneId ? 'selected' : ''}>${escape(zone.name)}</option>`).join('')}
            </select></label>${snippet('zone-yaml',yamlZone())}
            <automatic-blinds-zone id="widget-zone-preview"></automatic-blinds-zone>` :
            `<p class="muted">${escape(t('widgetNoZones'))}</p>`}
        </article>
      </div>
    </section>`
    const system = root.querySelector('#widget-system-preview')
    if (system) {
      system.setConfig({controls:!readOnly})
      system.preview = {view,language}
    }
    const zone = root.querySelector('#widget-zone-preview')
    if (zone) {
      zone.setConfig({zone_id:zoneId,controls:!readOnly})
      zone.preview = {view,language}
    }
    if (focus?.id) root.querySelector('#' + focus.id)?.focus({preventScroll:true})
    if (focus?.dataset.widget) root.querySelector(`[data-widget="${focus.dataset.widget}"]`)?.focus({preventScroll:true})
  }

  async function checkSetup() {
    if (pendingSetup) return pendingSetup
    pendingSetup = request('setup').then(result => {
      setup = result
      setupError = undefined
    }).catch(error => {
      setupError = error.message
    }).finally(() => {
      pendingSetup = undefined
      if (!root.hidden) render()
    })
    return pendingSetup
  }

  async function refresh() {
    if (root.hidden || busy || pendingView) return
    pendingView = request('view').then(next => {
      const current = view && {...view,clockAt:undefined}
      const updated = {...next,clockAt:undefined}
      if (JSON.stringify(current) !== JSON.stringify(updated)) {
        view = next
        render()
      }
    }).catch(error => notify(error.message,true)).finally(() => {pendingView = undefined})
    return pendingView
  }

  async function copy(key) {
    const code = root.querySelector('#widget-' + key)
    if (!code?.textContent) return
    try {
      await navigator.clipboard.writeText(code.textContent)
      notify(t('widgetCopied'))
    } catch {
      const range = document.createRange()
      range.selectNodeContents(code)
      const selection = window.getSelection()
      selection.removeAllRanges()
      selection.addRange(range)
      if (document.execCommand('copy')) notify(t('widgetCopied'))
    }
  }

  async function testConnection() {
    try {
      let hass
      try { hass = window.parent.document.querySelector('home-assistant')?.hass } catch {}
      const status = await readWidgetStatus(hass)
      return {label:status.accessDenied ? 'widgetAdmin' : status.connected ? 'widgetConnectionOk' : 'widgetConnectionOffline'}
    } catch (error) {
      return {label:widgetErrorLabel(error?.code),detail:[error?.code,error?.message].filter(Boolean).join(' · ')}
    }
  }

  root.addEventListener('change',event => {
    if (event.target.id === 'widget-zone') zoneId = event.target.value
    if (event.target.id === 'widget-read-only') readOnly = event.target.checked
    render()
  })

  root.addEventListener('click',async event => {
    const action = event.target.closest('[data-widget]')?.dataset.widget
    if (!action || busy) return
    if (action.startsWith('copy-')) return copy(action.slice(5))
    busy = true
    render()
    try {
      if (action === 'test-connection') connectionResult = await testConnection()
      else {
        setup = await request(action,'POST')
        setupError = undefined
      }
    } catch (error) {
      setupError = error.message
    } finally {
      busy = false
      render()
    }
  })

  return {
    show(nextLanguage) {
      const changed = language !== nextLanguage || root.hidden
      root.hidden = false
      language = nextLanguage
      if (changed) {
        render()
        void checkSetup()
        void refresh()
      }
    },
    hide() {root.hidden = true},
    refresh,
  }
}
