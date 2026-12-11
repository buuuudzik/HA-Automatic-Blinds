import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises'
import {request} from 'node:http'
import {once} from 'node:events'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createRuntime} from '../runtime.mjs'
import {startWidgetBridge} from '../widget-bridge.mjs'
import {createApp} from '../server.mjs'
import {validateConfig} from '../configuration.mjs'

const example = JSON.parse(await readFile(new URL('../../examples/basic.json',import.meta.url)))
const blind = example.zones[0].blinds[0]
const ha = {
  connect({snapshot}) {
    snapshot([
      {entity_id:example.entities.dayNightScene,state:'on'},
      {entity_id:example.entities.sunStatus,state:'above_horizon',attributes:{azimuth:183,elevation:22}},
      {entity_id:example.entities.weather,state:'cloudy',attributes:{cloud_coverage:70,temperature:50,temperature_unit:'°F'}},
      {entity_id:blind.entityId,state:'open',attributes:{current_position:75,supported_features:15}},
    ],'Europe/Warsaw')
    return () => {}
  },
}

async function fixture(t) {
  const temp = await mkdtemp(join(process.platform === 'darwin' ? '/tmp' : tmpdir(),'ab-widgets-'))
  const runtime = createRuntime({ha,file:join(temp,'app.json'),consoleLog:() => {}})
  t.after(async () => {await runtime.stop(); await rm(temp,{recursive:true,force:true})})
  return {temp,runtime}
}

test('installer writes a stable resource and versioned assets and registers integration without replacing existing YAML',async t => {
  const {temp,runtime} = await fixture(t)
  const yaml = join(temp,'configuration.yaml')
  const original = 'default_config:\n# Keep this line\nautomation: !include automations.yaml\n'
  await writeFile(yaml,original)
  const app = createApp(runtime,{home:temp,ingress:'127.0.0.1'})
  app.listen(0,'127.0.0.1')
  await once(app,'listening')
  t.after(() => {app.close();app.closeAllConnections()})
  const base = 'http://127.0.0.1:' + app.address().port
  const get = async (path,post = false) => {
    const response = await fetch(base + path,post ? {
      method:'POST',headers:{'Content-Type':'application/json'},body:'{}',
    } : {})
    assert.equal(response.status,200)
    return response.json()
  }
  assert.equal((await get('/api/widgets/setup')).state,'missing')
  const installed = await get('/api/widgets/install',true)
  assert.equal(installed.state,'current')
  assert.equal(installed.resource,'/local/automatic_blinds/dashboard.js')
  const widgetDirectory = join(temp,'www','automatic_blinds')
  const {version} = JSON.parse(await readFile(join(widgetDirectory,'version.json'),'utf8'))
  assert.match(version,/^[a-f0-9]{16}$/)
  const currentLoader = await readFile(join(widgetDirectory,'dashboard.js'),'utf8')
  assert.match(currentLoader,/cache:'no-store'/)
  assert.equal(await readFile(join(widgetDirectory,'automatic-blinds-cards.js'),'utf8'),currentLoader)
  assert.ok((await readFile(join(widgetDirectory,'card-'+version+'.js'))).length > 0)
  const manifest = JSON.parse(await readFile(join(temp,'custom_components','automatic_blinds','manifest.json')))
  assert.equal(manifest.domain,'automatic_blinds')
  assert.equal((await get('/api/widgets/configure',true)).configured,true)
  await get('/api/widgets/configure',true)
  const updated = await readFile(yaml,'utf8')
  assert.ok(updated.startsWith(original))
  assert.equal(updated.match(/^automatic_blinds:/gm).length,1)
})

test('dashboard bridge restricts the API to compact status, arming and locks',async t => {
  const {temp,runtime} = await fixture(t)
  const config = structuredClone(example)
  delete config.entities.enabledStatus
  Object.assign(config.zones[0].blinds[0],{appearance:'curtain',movement:'split'})
  await runtime.import(config)
  const bridge = await startWidgetBridge(runtime,temp)
  t.after(() => {bridge.close();bridge.closeAllConnections()})
  const socketPath = join(temp,'.automatic_blinds','cards.sock')
  const call = (path,value) => new Promise((resolve,reject) => {
    const req = request({socketPath,path,method:value ? 'POST' : 'GET'},response => {
      let body = ''
      response.setEncoding('utf8')
      response.on('data',chunk => {body += chunk})
      response.on('end',() => resolve({status:response.statusCode,value:JSON.parse(body)}))
      response.on('error',reject)
    })
    req.on('error',reject)
    req.end(value ? JSON.stringify(value) : undefined)
  })
  const {value:view} = await call('/view')
  assert.equal(view.zones[0].blinds[0].position,25)
  assert.deepEqual(view.conditions,{azimuth:183,elevation:22,condition:'cloudy',cloud:70,temperature:10})
  assert.equal(view.zones[0].blinds[0].movement,'split')
  assert.equal(view.zones[0].blinds[0].appearance,'curtain')
  assert.equal(view.config,undefined)
  assert.equal(view.history,undefined)
  assert.equal((await call('/arm',{armed:true})).value.armed,true)
  const zoneId = String(config.zones[0].id)
  const lock = await call('/lock',{zoneId,feature:'day',enabled:false})
  assert.equal(lock.value.zones[0].lock.day,false)
  assert.equal((await call('/lock',{zoneId:'unknown',feature:'day',enabled:false})).status,400)
  assert.equal((await call('/api/config')).status,404)
})

test('widget status keeps configured blinds available even when persisted decisions have no blind summaries',async t => {
  const temp = await mkdtemp(join(tmpdir(),'ab-widget-summary-'))
  const file = join(temp,'app.json')
  await writeFile(file,JSON.stringify({config:example,summary:{zones:[{}]},manualMoves:{}}))
  const runtime = createRuntime({ha:{connect:() => () => {}},file,consoleLog:() => {}})
  t.after(async () => {await runtime.stop(); await rm(temp,{recursive:true,force:true})})
  assert.equal(runtime.widgetView().zones[0].blinds[0].entityId,blind.entityId)
})

test('display choices are optional and reject unsupported directions',() => {
  const config = structuredClone(example)
  assert.doesNotThrow(() => validateConfig(config))
  config.zones[0].blinds[0].appearance = 'curtain'
  config.zones[0].blinds[0].movement = 'split'
  assert.doesNotThrow(() => validateConfig(config))
  config.zones[0].blinds[0].movement = 'rotate'
  assert.throws(() => validateConfig(config),/Invalid/)
})
