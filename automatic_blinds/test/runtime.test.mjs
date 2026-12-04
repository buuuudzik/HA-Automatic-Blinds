import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, readFileSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {once} from 'node:events'
import {createRuntime} from '../runtime.mjs'
import {createApp} from '../server.mjs'

const config = JSON.parse(readFileSync(new URL('../../examples/basic.json',import.meta.url)))
const {entities} = config
const cover = config.zones[0].blinds[0].entityId
const at = Date.parse('2026-07-12T10:15:00Z')
const state = (id, value, attributes = {}, updated = at - 3 * 3600000) =>
  ({entity_id:id, state:value, attributes, last_updated:new Date(updated).toISOString()})

function fixture(t) {
  const temp = mkdtempSync(join(tmpdir(),'automatic-blinds-'))
  const file = join(temp,'data.json')
  const calls = []
  let listeners
  let time = at
  let reject = false
  const ha = {
    connect(next) { listeners = next; return () => {} },
    call(type,payload) {
      calls.push({type,...payload})
      if (reject) return Promise.reject(new Error('Home Assistant: service unavailable'))
      return Promise.resolve()
    },
  }
  const start = () => createRuntime({ha,file,now:() => time,consoleLog:() => {}})
  const runtime = start()
  t.after(async () => {
    await runtime.stop()
    rmSync(temp,{recursive:true,force:true})
  })
  const snapshot = ({scene = 'on', position = 100, coverUpdated, elevation = 33} = {}) => listeners.snapshot([
    state(entities.dayNightScene,scene), state(entities.enabledStatus,'on'),
    state(entities.sunStatus,'above_horizon',{azimuth:180,elevation}),
    state(entities.daySceneHour,'07:30:00'), state(entities.nightSceneHour,'21:00:00'),
    state(entities.temperature,'24'), state(entities.weather,'sunny'),
    state(cover,'open',{current_position:position},coverUpdated),
  ],'Europe/Warsaw')
  const sceneChange = (oldValue,newValue) => listeners.event({data:{
    entity_id:entities.dayNightScene,
    old_state:state(entities.dayNightScene,oldValue),
    new_state:state(entities.dayNightScene,newValue,{},time),
  }})
  return {runtime,calls,snapshot,sceneChange,start,setTime:value => {time = value},reject:() => {reject = true}}
}

test('import previews solar correction and arming sends the inverted position',async t => {
  const {runtime,calls,snapshot,start,setTime} = fixture(t)
  snapshot()
  await runtime.import(config)
  await runtime.evaluate()
  assert.equal(runtime.status().history[0].status,'preview')
  assert.equal(calls.length,0)

  await runtime.arm(true)
  await runtime.evaluate()
  assert.deepEqual(calls[0],{
    type:'call_service',domain:'cover',service:'set_cover_position',
    target:{entity_id:cover},service_data:{position:5},
  })
  assert.equal(runtime.status().history[0].status,'accepted')
  assert.equal(runtime.status().summary.zones[0].blinds[0].target,95)

  const restarted = start()
  t.after(() => restarted.stop())
  setTime(at + 15 * 60000)
  snapshot({position:5,coverUpdated:at + 5000})
  await restarted.evaluate()
  assert.equal(restarted.status().history[0].status,'accepted')
  assert.equal(restarted.status().summary.zones[0].blinds[0].status,'in-target')
})

test('scene schedule uses the Home Assistant clock and waits for the helper change',async t => {
  const {runtime,calls,snapshot,sceneChange,setTime} = fixture(t)
  snapshot({coverUpdated:at - 30000})
  await runtime.import(config)
  await runtime.arm(true)
  await runtime.evaluate()
  assert.equal(runtime.status().summary.zones[0].blinds[0].status,'manual-lock')
  assert.equal(calls.length,0)

  // 19:01 UTC is 21:01 in Warsaw. The scene can change outside quarter-hour checks.
  setTime(Date.parse('2026-07-12T19:01:00Z'))
  await runtime.evaluate()
  assert.equal(calls[0].service,'turn_off')
  assert.equal(calls.length,1)
  sceneChange('on','off')
  await runtime.evaluate()
  assert.equal(calls[1].service,'set_cover_position')
  assert.equal(calls[1].service_data.position,0)
})

test('failed service calls are logged and do not clear a later manual lock',async t => {
  const {runtime,snapshot,reject,setTime} = fixture(t)
  snapshot()
  await runtime.import(config)
  await runtime.arm(true)
  reject()
  await runtime.evaluate()
  assert.equal(runtime.status().history[0].status,'error')
  assert.match(runtime.status().logs[0].message,/service unavailable/)

  setTime(at + 15 * 60000)
  snapshot({coverUpdated:at + 5000})
  await runtime.evaluate()
  assert.equal(runtime.status().summary.zones[0].blinds[0].status,'manual-lock')
})

test('ingress serves the panel and accepts a configuration import',async t => {
  const {runtime} = fixture(t)
  const server = createApp(runtime,{ingress:'127.0.0.1'})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(() => { server.close(); server.closeAllConnections() })
  const base = 'http://127.0.0.1:' + server.address().port
  const panel = await fetch(base)
  assert.equal(panel.status,200)
  assert.match(await panel.text(),/Automatic Blinds/)
  const rejected = await fetch(base + '/api/config',{method:'POST',body:'{}'})
  assert.equal(rejected.status,400)
  const imported = await fetch(base + '/api/config',{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(config),
  })
  assert.equal(imported.status,200)
  const response = await fetch(base + '/api/status')
  const status = await response.json()
  assert.deepEqual(status.config,config)
  assert.equal(status.armed,false)
})

test('zone and global locks gate independent day, night and shading actions',async t => {
  const {runtime,calls,snapshot,sceneChange,setTime} = fixture(t)
  const multiple = structuredClone(config)
  multiple.zones.push({
    ...multiple.zones[0],id:'second',name:'Second',
    blinds:[{name:'Second',entityId:'cover.second_window'}],
  })
  snapshot({scene:'off'})
  await runtime.import(multiple)
  await runtime.arm(true)

  await runtime.changeLock({zoneId:'living-room',feature:'day',enabled:false})
  sceneChange('off','on')
  await runtime.evaluate()
  assert.deepEqual(calls.map(call => call.target.entity_id),['cover.second_window'])
  assert.equal(runtime.status().runs.find(run => run.trigger === 'scene-change').zones[0].reason,'Zone day scene disabled')

  setTime(at + 15 * 60_000)
  await runtime.changeLock({zoneId:null,feature:'shade',enabled:false})
  await runtime.evaluate()
  assert.equal(calls.length,1)
  assert.equal(runtime.status().summary.zones[0].reason,'Global solar shading disabled')
  await runtime.changeLock({zoneId:null,feature:'shade',enabled:true})
  await runtime.changeLock({zoneId:'living-room',feature:'shade',enabled:false})
  await runtime.evaluate()
  assert.equal(runtime.status().summary.zones[0].reason,'Zone solar shading disabled')

  await runtime.changeLock({zoneId:null,feature:'night',enabled:false})
  setTime(Date.parse('2026-07-12T19:01:00Z'))
  await runtime.evaluate()
  assert.equal(calls.length,1)
  assert.equal(runtime.status().summary.blockedTransition,'Global night scene disabled')
  sceneChange('on','off')
  await runtime.evaluate()
  assert.equal(calls.length,1)
  assert.equal(runtime.status().runs.find(run => run.trigger === 'scene-change').zones[0].reason,'Global night scene disabled')

  await runtime.changeLock({zoneId:null,feature:'night',enabled:true})
  await runtime.changeLock({zoneId:'second',feature:'enabled',enabled:false})
  setTime(Date.parse('2026-07-13T10:15:00Z'))
  sceneChange('off','on')
  await runtime.evaluate()
  assert.equal(calls.length,1)
  assert.equal(runtime.status().runs.find(run => run.trigger === 'scene-change').zones[1].reason,'Zone automation disabled')
})

test('temporary pauses persist, expire at the deadline, and can be ended early',async t => {
  const {runtime,calls,snapshot,start,setTime} = fixture(t)
  snapshot()
  await runtime.import(config)
  await runtime.arm(true)
  await runtime.changeLock({zoneId:'living-room',hours:4,reason:'cleaning'})
  await runtime.evaluate()
  assert.equal(calls.length,0)
  assert.match(runtime.status().summary.zones[0].reason,/Zone paused for cleaning/)
  const pause = runtime.status().locks.zones[0].scope.pause
  assert.deepEqual(pause,{reason:'cleaning',startedAt:at,until:at + 4 * 3_600_000})

  const restarted = start()
  t.after(() => restarted.stop())
  snapshot()
  setTime(pause.until)
  await restarted.evaluate()
  assert.equal(calls.length,1)

  await restarted.changeLock({zoneId:null,hours:8,reason:'service'})
  await restarted.evaluate()
  assert.equal(calls.length,1)
  assert.match(restarted.status().summary.zones[0].reason,/Global paused for service/)
  await restarted.changeLock({zoneId:null,hours:24,reason:'service'})
  assert.equal(restarted.status().locks.global.pause.until,pause.until + 24 * 3_600_000)
  await restarted.changeLock({zoneId:null,hours:0})
  assert.equal(restarted.status().locks.global.pause,undefined)
  await restarted.evaluate()
  assert.equal(calls.length,2)
  assert.throws(() => restarted.changeLock({zoneId:null,hours:5,reason:'service'}),/Invalid/)
  await assert.rejects(restarted.changeLock({zoneId:'missing',feature:'day',enabled:false}),/Unknown zone/)
})
