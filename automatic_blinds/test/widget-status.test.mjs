import test from 'node:test'
import assert from 'node:assert/strict'
import packageInfo from '../package.json' with {type:'json'}

test('a stalled widget status request times out and recovers on the next poll',async t => {
  const elements = new Map()
  t.mock.method(globalThis,'setInterval',() => 0)
  t.mock.method(globalThis,'clearInterval',() => {})
  const timer = new Map()
  t.mock.method(globalThis,'setTimeout',(run,delay) => {
    const id = Symbol()
    timer.set(id,{run,delay})
    return id
  })
  t.mock.method(globalThis,'clearTimeout',id => timer.delete(id))
  const runTimer = delay => {
    const entry = [...timer].find(([,task]) => task.delay === delay)
    assert.ok(entry)
    timer.delete(entry[0])
    entry[1].run()
  }

  globalThis.CSSStyleSheet = class {replaceSync() {}}
  globalThis.HTMLElement = class {
    isConnected = true
    attachShadow() {
      const listeners = new Map()
      this.shadowRoot = {listeners,addEventListener(type,fn) {listeners.set(type,fn)},querySelector() {return null}}
      return this.shadowRoot
    }
  }
  globalThis.customElements = {get:name => elements.get(name), define:(name,element) => elements.set(name,element)}
  globalThis.window = {}
  const {readWidgetStatus,widgetErrorLabel} = await import('../cards/index.js')

  const Card = elements.get('automatic-blinds')
  const card = new Card()
  t.after(() => card.disconnectedCallback())
  const connection = {}
  card.hass = {connection,language:'pl',callWS:() => new Promise(() => {})}
  assert.match(card.shadowRoot.innerHTML,/Wczytywanie stanu widżetu/)
  assert.ok(card.shadowRoot.innerHTML.includes('v' + packageInfo.version))

  runTimer(15000)
  await new Promise(resolve => setImmediate(resolve))
  assert.match(card.shadowRoot.innerHTML,/Home Assistant nie odpowiedział na czas/)

  const limitedView = {
    limited:true, connected:true, clockAt:Date.now(), global:{},
    zones:[{id:'room',name:'Salon',lock:{},blinds:[{name:'Roleta',position:25}]}],
  }
  card.hass = {connection,language:'pl',callWS:async () => limitedView}
  runTimer(5000)
  await new Promise(resolve => setImmediate(resolve))
  assert.match(card.shadowRoot.innerHTML,/Roleta<\/h3>[\s\S]*25%/)
  assert.doesNotMatch(card.shadowRoot.innerHTML,/wyłączon|data-action=/i)

  connection.connected = false
  card.hass = {connection,language:'pl',callWS:async () => assert.fail('Disconnected transport must not queue a request')}
  runTimer(5000)
  await new Promise(resolve => setImmediate(resolve))
  assert.match(card.shadowRoot.innerHTML,/role="status"/)
  assert.match(card.shadowRoot.innerHTML,/Roleta<\/h3>[\s\S]*25%/)

  connection.connected = true
  card.hass = {connection,language:'pl',callWS:async () => ({accessDenied:true,zones:[]})}
  assert.match(card.shadowRoot.innerHTML,/data-action="retry"/)
  card.shadowRoot.listeners.get('click')({target:{closest:() => ({dataset:{action:'retry'}})}})
  await new Promise(resolve => setImmediate(resolve))
  assert.match(card.shadowRoot.innerHTML,/Widżety są dostępne tylko dla administratorów/)
  assert.doesNotMatch(card.shadowRoot.innerHTML,/Roleta<\/h3>[\s\S]*25%/)

  card.disconnectedCallback()
  const upgraded = new Card()
  Object.defineProperty(upgraded,'hass',{configurable:true,value:{
    language:'pl',callWS:async ({type}) => {
      assert.equal(type,'automatic_blinds/status')
      return limitedView
    },
  }})
  upgraded.connectedCallback()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(Object.hasOwn(upgraded,'hass'),false)
  assert.match(upgraded.shadowRoot.innerHTML,/Roleta<\/h3>[\s\S]*25%/)
  upgraded.disconnectedCallback()

  const lateHost = new Card()
  lateHost.setConfig({language:'pl'})
  lateHost.connectedCallback()
  runTimer(15000)
  assert.match(lateHost.shadowRoot.innerHTML,/Panel nie połączył karty/)
  assert.ok(lateHost.shadowRoot.innerHTML.includes('v' + packageInfo.version))
  lateHost.hass = {language:'pl',callWS:async () => limitedView}
  await new Promise(resolve => setImmediate(resolve))
  assert.match(lateHost.shadowRoot.innerHTML,/Roleta<\/h3>[\s\S]*25%/)
  assert.doesNotMatch(lateHost.shadowRoot.innerHTML,/Panel nie połączył karty/)
  lateHost.disconnectedCallback()

  const integrated = new Card()
  integrated.ownerDocument = {querySelector:tag => {
    assert.equal(tag,'home-assistant')
    return {hass:{language:'pl',connection:{sendMessagePromise:async ({type}) => {
      assert.equal(type,'automatic_blinds/status')
      return limitedView
    }}}}
  }}
  integrated.connectedCallback()
  await new Promise(resolve => setImmediate(resolve))
  assert.match(integrated.shadowRoot.innerHTML,/Roleta<\/h3>[\s\S]*25%/)
  integrated.disconnectedCallback()

  // Lovelace supplies hass and its boolean preview flag before appending the card.
  for (const preview of [false,true]) {
    const dashboard = new Card()
    dashboard.isConnected = false
    dashboard.setConfig({language:'pl'})
    let calls = 0
    dashboard.hass = {language:'pl',callWS:async () => {
      calls++
      return limitedView
    }}
    dashboard.preview = preview
    dashboard.isConnected = true
    dashboard.connectedCallback()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(calls,1)
    assert.match(dashboard.shadowRoot.innerHTML,/Roleta<\/h3>[\s\S]*25%/)
    dashboard.preview = !preview
    assert.match(dashboard.shadowRoot.innerHTML,/Roleta<\/h3>[\s\S]*25%/)
    dashboard.disconnectedCallback()
  }

  const demo = new Card()
  demo.showDemo(limitedView,'pl')
  demo.hass = {callWS:async () => assert.fail('Demo must not query Home Assistant')}
  demo.connectedCallback()
  await new Promise(resolve => setImmediate(resolve))
  assert.match(demo.shadowRoot.innerHTML,/Roleta<\/h3>[\s\S]*25%/)
  demo.disconnectedCallback()

  const actions = []
  const system = new Card()
  const living = {id:'living',name:'Salon',lock:{},blinds:[
    {name:'Lewe',entityId:'cover.left',position:15,supportedFeatures:4},
    {name:'Prawe',entityId:'cover.right',position:70,positionInversed:true,supportedFeatures:4},
  ]}
  const kitchen = {id:'kitchen',name:'Kuchnia',lock:{},manualPreset:{name:'Wietrzenie',closedness:83},blinds:[
    {name:'Kuchnia',entityId:'cover.kitchen',position:0,supportedFeatures:4},
  ]}
  system.hass = {language:'pl',user:{is_admin:true},
    callWS:async () => ({connected:true,global:{},zones:[living,kitchen],enabledId:'input_boolean.auto_blinds',armed:true,
      conditions:{azimuth:180,elevation:21,condition:'cloudy',cloud:80,temperature:2.5}}),
    callService:async (domain,service,data) => actions.push([domain,service,data.entity_id,data.position]),
  }
  await new Promise(resolve => setImmediate(resolve))
  assert.match(system.shadowRoot.innerHTML,/<blind-visual[^>]*position="15"/)
  assert.match(system.shadowRoot.innerHTML,/Azymut słońca 180° · Wysokość 21°/)
  assert.match(system.shadowRoot.innerHTML,/Zachmurzenie 80%/)
  const move = async (value,zoneId) => {
    system.shadowRoot.listeners.get('click')({target:{closest:() => ({dataset:{action:'cover',value,cover:'all',zoneId}})}})
    await new Promise(resolve => setImmediate(resolve))
  }
  await move('open','living')
  await move('close','living')
  await move('preset','living')
  await move('preset','kitchen')
  await move('open','missing')
  system.shadowRoot.listeners.get('click')({target:{closest:() => ({dataset:{action:'arm'}})}})
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(actions,[
    ['cover','set_cover_position','cover.left',0],['cover','set_cover_position','cover.right',100],
    ['cover','set_cover_position','cover.left',100],['cover','set_cover_position','cover.right',0],
    ['cover','set_cover_position','cover.left',90],['cover','set_cover_position','cover.right',10],
    ['cover','set_cover_position','cover.kitchen',83],
    ['input_boolean','turn_off','input_boolean.auto_blinds',undefined],
  ])
  system.disconnectedCallback()

  await assert.rejects(readWidgetStatus({callWS:async () => ({zones:[null],global:{}})}),
    {code:'invalid_status'})
  assert.equal(widgetErrorLabel('automatic_blinds_unavailable'),'widgetBridgeUnavailable')
})
