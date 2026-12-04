import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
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
  let onCall
  const ha = {
    connect(next) { listeners = next; return () => {} },
    call(type,payload) {
      calls.push({type,...payload})
      if (reject) return Promise.reject(new Error('Home Assistant: service unavailable'))
      return Promise.resolve(onCall?.(payload))
    },
  }
  const start = () => createRuntime({ha,file,now:() => time,consoleLog:() => {}})
  const runtime = start()
  t.after(async () => {
    await runtime.stop()
    rmSync(temp,{recursive:true,force:true})
  })
  const snapshot = ({scene = 'on', position = 100, coverUpdated, sceneUpdated, elevation = 33, extra = []} = {}) => listeners.snapshot([
    state(entities.dayNightScene,scene,{},sceneUpdated), state(entities.enabledStatus,'on'),
    state(entities.sunStatus,'above_horizon',{azimuth:180,elevation}),
    state(entities.daySceneHour,'07:30:00'), state(entities.nightSceneHour,'21:00:00'),
    state(entities.temperature,'24'), state(entities.weather,'sunny'),
    state(cover,'open',{current_position:position},coverUpdated), ...extra,
  ],'Europe/Warsaw')
  const sceneChange = (oldValue,newValue) => listeners.event({data:{
    entity_id:entities.dayNightScene,
    old_state:state(entities.dayNightScene,oldValue),
    new_state:state(entities.dayNightScene,newValue,{},time),
  }})
  const coverChange = (position,{phase = 'open',context,attributes = {}} = {}) => listeners.event({data:{
    entity_id:cover,
    new_state:{...state(cover,phase,{...attributes,current_position:position},time),context},
  }})
  return {
    runtime,calls,snapshot,sceneChange,coverChange,start,setTime:value => {time = value},
    reject:() => {reject = true},onCall:callback => {onCall = callback},
  }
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
  const {runtime,calls,snapshot,sceneChange,coverChange,setTime} = fixture(t)
  snapshot()
  await runtime.import(config)
  await runtime.arm(true)
  coverChange(85)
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
  const {runtime,snapshot,coverChange,reject,setTime} = fixture(t)
  snapshot()
  await runtime.import(config)
  await runtime.arm(true)
  reject()
  await runtime.evaluate()
  assert.equal(runtime.status().history[0].status,'error')
  assert.match(runtime.status().logs[0].message,/service unavailable/)

  setTime(at + 15 * 60000)
  coverChange(70)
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
  snapshot({scene:'off',position:0})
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

test('fresh snapshots and attribute-only updates do not count as external movement',async t => {
  const {runtime,snapshot,coverChange,start,setTime} = fixture(t)
  snapshot({position:60,coverUpdated:at - 1000})
  await runtime.import(config)
  await runtime.evaluate()
  assert.equal(runtime.status().summary.zones[0].blinds[0].status,'command')
  coverChange(60,{attributes:{battery_level:47}})
  await runtime.evaluate()
  assert.equal(runtime.status().summary.zones[0].blinds[0].status,'command')

  const restarted = start()
  t.after(() => restarted.stop())
  setTime(at + 15 * 60_000)
  snapshot({position:65,coverUpdated:at + 14 * 60_000})
  coverChange(65,{attributes:{battery_level:46}})
  await restarted.evaluate()
  assert.equal(restarted.status().summary.zones[0].blinds[0].status,'command')
})

test('service context matches delayed movement across restart and configuration import',async t => {
  const {runtime,snapshot,coverChange,start,setTime,onCall} = fixture(t)
  snapshot()
  await runtime.import(config)
  await runtime.arm(true)
  onCall(() => {
    coverChange(75,{phase:'closing', context:{id:'app-command',user_id:'supervisor'}})
    return {context:{id:'app-command',user_id:'supervisor'}}
  })
  await runtime.evaluate()
  await runtime.evaluate()
  assert.equal(runtime.status().summary.zones[0].blinds[0].status,'command')

  const restarted = start()
  t.after(() => restarted.stop())
  setTime(at + 15 * 60_000)
  snapshot({position:75,coverUpdated:at})
  await restarted.import(config)
  coverChange(5,{context:{id:'delayed-update',parent_id:'app-command'}})
  await restarted.evaluate()
  assert.equal(restarted.status().summary.zones[0].blinds[0].status,'in-target')
})

test('movement toward an app target without context is ignored, but external input locks immediately',async t => {
  const {runtime,snapshot,coverChange,setTime,onCall} = fixture(t)
  snapshot()
  await runtime.import(config)
  await runtime.arm(true)
  onCall(() => ({context:{id:'app-command',user_id:'supervisor'}}))
  await runtime.evaluate()
  setTime(at + 60_000)
  coverChange(45,{phase:'closing'})
  await runtime.evaluate()
  assert.equal(runtime.status().summary.zones[0].blinds[0].status,'waiting')
  setTime(at + 90_000)
  coverChange(20,{phase:'closing',context:{id:'manual',user_id:'resident'}})
  await runtime.evaluate()
  assert.equal(runtime.status().summary.zones[0].blinds[0].status,'manual-lock')
})

test('verified external movement survives restart and expires two hours from the last observed movement',async t => {
  const {runtime,snapshot,coverChange,start,setTime} = fixture(t)
  snapshot()
  await runtime.import(config)
  coverChange(65)
  const movedAt = at + 10_000
  setTime(movedAt)
  coverChange(45)
  await runtime.evaluate()
  const expected = new Date(movedAt + 2 * 3600000).toISOString()
  assert.equal(runtime.status().summary.zones[0].blinds[0].lockedUntil,expected)

  const restarted = start()
  t.after(() => restarted.stop())
  setTime(at + 15 * 60_000)
  snapshot({position:45,coverUpdated:at + 14 * 60_000})
  await restarted.import(config)
  coverChange(45,{attributes:{battery_level:80}})
  await restarted.evaluate()
  assert.equal(restarted.status().summary.zones[0].blinds[0].lockedUntil,expected)
  setTime(movedAt + 2 * 3600000)
  await restarted.evaluate()
  assert.equal(restarted.status().summary.zones[0].blinds[0].lockedUntil,undefined)
})

test('contextless movement away from the app target is external and the day scene can clear its lock',async t => {
  const {runtime,snapshot,coverChange,sceneChange,setTime} = fixture(t)
  snapshot({position:90})
  await runtime.import(config)
  await runtime.arm(true)
  await runtime.evaluate()

  setTime(at + 60_000)
  coverChange(95,{phase:'opening'})
  await runtime.evaluate()
  assert.equal(runtime.status().summary.zones[0].blinds[0].status,'manual-lock')

  sceneChange('on','off')
  await runtime.evaluate()
  assert.equal(runtime.status().summary.zones[0].blinds[0].status,'manual-lock')
  sceneChange('off','on')
  await runtime.evaluate()
  assert.equal(runtime.status().history[0].trigger,'scene-change')
  assert.equal(runtime.status().history[0].status,'accepted')
  assert.equal(runtime.status().summary.zones[0].blinds[0].lockedUntil,undefined)
})

test('zone controls open, close and apply the named preset using each blind’s position scale',async t => {
  const {runtime,calls,snapshot} = fixture(t)
  const direct = 'cover.direct_window'
  const native = 'cover.native_window'
  const other = 'cover.other_zone'
  const input = structuredClone(config)
  input.zones[0].manualPreset = {name:'Half shade',closedness:35,icon:'sun'}
  input.zones[0].blinds.push({name:'Direct',entityId:direct},{name:'Native',entityId:native})
  input.zones.push({id:'other',name:'Other',blinds:[{name:'Other',entityId:other}]})
  snapshot({extra:[
    state(direct,'open',{current_position:0,supported_features:4}),
    state(native,'open',{supported_features:3}),
    state(other,'open',{current_position:20,supported_features:4}),
  ]})
  await runtime.import(input)
  const move = action => runtime.moveZone({zoneId:'living-room',action})
  assert.deepEqual(await move('open'),{accepted:3,total:3})
  assert.deepEqual(await move('close'),{accepted:3,total:3})
  assert.deepEqual(await move('preset'),{accepted:2,total:3})
  assert.deepEqual(calls.map(call => [call.target.entity_id, call.service,call.service_data?.position]),[
    [cover,'set_cover_position',100],[direct,'set_cover_position',0],[native,'open_cover',undefined],
    [cover,'set_cover_position',0],[direct,'set_cover_position',100],[native,'close_cover',undefined],
    [cover,'set_cover_position',65],[direct,'set_cover_position',35],
  ])
  const {history} = runtime.status()
  assert.equal(history[0].trigger,'manual')
  assert.equal(history[0].status,'error')
  assert.equal(history[1].reason,'Half shade')
  assert.deepEqual(runtime.widgetView().zones[0].manualPreset,input.zones[0].manualPreset)
  await runtime.evaluate()
  assert.equal(runtime.status().summary.zones[0].blinds[0].status,'manual-lock')
  await assert.rejects(runtime.moveZone({zoneId:'other',action:'preset'}),/missing position preset/)
  await assert.rejects(runtime.moveZone({zoneId:'unknown',action:'open'}),/Unknown zone/)
  input.zones[0].manualPreset.icon = 'unsupported'
  assert.throws(() => runtime.import(input),/Invalid manual position preset/)
})

test('night status shows the closed target and omits the hypothetical solar target',async t => {
  const {runtime,snapshot,setTime,calls} = fixture(t)
  setTime(at + 60_000)
  snapshot({scene:'off',position:5})
  await runtime.import(config)
  await runtime.evaluate()
  const summary = runtime.status().summary
  assert.equal(summary.result,'night scene - no sun correction')
  assert.equal(summary.zones[0].shade,undefined)
  assert.equal(summary.zones[0].blinds[0].position,95)
  assert.equal(summary.zones[0].blinds[0].target,100)
  assert.match(summary.zones[0].blinds[0].reason,/not fully closed/)
  assert.equal(calls.length,0)
})

test('retries only unsettled night scene commands and backs off after two quick retries',async t => {
  const {runtime,calls,snapshot,sceneChange,setTime} = fixture(t)
  const input = structuredClone(config)
  const native = 'cover.native_night'
  input.zones[0].blinds.push({name:'Native',entityId:native})
  snapshot({position:100,extra:[state(native,'closed',{supported_features:2})]})
  await runtime.import(input)
  await runtime.arm(true)
  sceneChange('on','off')
  await runtime.evaluate()
  assert.equal(calls.length,2)
  assert.ok(calls.some(call => call.target.entity_id === native && call.service === 'close_cover'))

  for (const minute of [2,4,6]) {
    setTime(at + minute * 60_000)
    await runtime.evaluate()
  }
  assert.equal(calls.filter(call => call.target.entity_id === cover).length,3)
  assert.equal(calls.filter(call => call.target.entity_id === native).length,1)
  assert.equal(runtime.status().history.filter(entry => entry.trigger === 'scene-retry').length,2)
  setTime(at + 14 * 60_000)
  await runtime.evaluate()
  assert.equal(calls.filter(call => call.target.entity_id === cover).length,4)
})

test('night retry respects manual movement and zone and global night locks',async t => {
  const {runtime,calls,snapshot,sceneChange,coverChange,setTime} = fixture(t)
  snapshot({position:60})
  await runtime.import(config)
  await runtime.arm(true)
  sceneChange('on','off')
  await runtime.evaluate()

  await runtime.changeLock({zoneId:'living-room',feature:'night',enabled:false})
  setTime(at + 2 * 60_000)
  await runtime.evaluate()
  assert.equal(calls.length,1)
  await runtime.changeLock({zoneId:null,feature:'night',enabled:false})
  await runtime.changeLock({zoneId:'living-room',feature:'night',enabled:true})
  await runtime.evaluate()
  assert.equal(calls.length,1)

  coverChange(95,{phase:'opening',context:{id:'manual',user_id:'resident'}})
  await runtime.changeLock({zoneId:null,feature:'night',enabled:true})
  await runtime.evaluate()
  assert.equal(calls.length,1)
  assert.equal(runtime.status().summary.zones[0].blinds[0].status,'manual-lock')
})

test('night scene leaves an active manual override and closes at its expiry',async t => {
  const {runtime,calls,snapshot,sceneChange,setTime,coverChange} = fixture(t)
  snapshot({position:65})
  await runtime.import(config)
  await runtime.arm(true)
  coverChange(100,{context:{id:'manual',user_id:'resident'}})
  setTime(at + 60_000)
  sceneChange('on','off')
  await runtime.evaluate()
  assert.equal(calls.length,0)
  assert.equal(runtime.status().summary.zones[0].blinds[0].status,'manual-lock')

  setTime(at + 2 * 3600000 - 1)
  await runtime.evaluate()
  assert.equal(calls.length,0)
  setTime(at + 2 * 3600000)
  await runtime.evaluate()
  assert.equal(calls.length,1)
  assert.equal(calls[0].target.entity_id,cover)
  assert.equal(calls[0].service_data.position,0)
  assert.equal(runtime.status().history[0].trigger,'night-manual-expiry')
  await runtime.evaluate()
  assert.equal(calls.length,1)
})

test('reconnect recovers a known old closure once and leaves an already confirmed blind alone',async t => {
  const {runtime,calls,snapshot,sceneChange,setTime,start} = fixture(t)
  const other = 'cover.closed_on_night'
  const extra = [state(other,'closed',{current_position:0,supported_features:4})]
  const input = structuredClone(config)
  input.zones[0].blinds.push({name:'Other',entityId:other,positionInversed:true})
  snapshot({extra})
  await runtime.import(input)
  await runtime.arm(true)
  sceneChange('on','off')
  await runtime.evaluate()
  assert.equal(calls.length,2)

  setTime(at + 25 * 60_000)
  const restarted = start()
  t.after(() => restarted.stop())
  snapshot({scene:'off',sceneUpdated:at,extra})
  await restarted.evaluate()
  assert.equal(calls.length,3)
  assert.equal(calls[2].target.entity_id,cover)
  assert.equal(restarted.status().history[0].trigger,'scene-retry')
  await restarted.evaluate()
  assert.equal(calls.length,3)
})

test('single-blind close is restricted to that blind and validates zone membership',async t => {
  const {runtime,calls,snapshot} = fixture(t)
  const other = 'cover.neighbor'
  const input = structuredClone(config)
  input.zones.push({id:'other',name:'Other',blinds:[{name:'Neighbor',entityId:other}]})
  snapshot({scene:'off',extra:[state(other,'open',{current_position:20})]})
  await runtime.import(input)
  assert.deepEqual(await runtime.moveZone({zoneId:'living-room',action:'close',entityId:cover}),{accepted:1,total:1})
  assert.equal(calls[0].target.entity_id,cover)
  assert.equal(calls[0].service_data.position,0)
  await assert.rejects(runtime.moveZone({zoneId:'living-room',action:'close',entityId:other}),/Unknown blind in zone/)
  assert.equal(calls.length,1)
})

test('the expiry timer closes a blind between normal minute checks',async t => {
  const temp = mkdtempSync(join(tmpdir(),'automatic-blinds-expiry-'))
  const file = join(temp,'state.json')
  const night = Date.parse('2026-07-12T19:01:00Z')
  const clockStart = Date.now()
  const deadline = night + 150
  writeFileSync(file,JSON.stringify({config,armed:true,manualMoves:{[cover]:deadline - 2*3600000}}))
  let call
  const commanded = new Promise(resolve => {call = resolve})
  const ha = {
    connect({snapshot}) {
      snapshot([
        state(entities.dayNightScene,'off',{},night - 60_000),
        state(entities.enabledStatus,'on'),
        state(cover,'open',{current_position:100}),
      ],'Europe/Warsaw')
      return () => {}
    },
    call(type,payload) {call(payload); return Promise.resolve()},
  }
  const runtime = createRuntime({ha,file,now:() => night + Date.now() - clockStart,consoleLog:() => {}})
  t.after(async () => {await runtime.stop();rmSync(temp,{recursive:true,force:true})})
  let timeout
  try {
    const payload = await Promise.race([commanded,new Promise((_,reject) => {
      timeout = setTimeout(() => reject(new Error('Manual expiry did not trigger a close')),2000)
    })])
    assert.equal(payload.target.entity_id,cover)
    assert.equal(payload.service_data.position,0)
    assert.ok(Date.now() - clockStart >= 150)
  } finally {
    clearTimeout(timeout)
  }
})

test('night startup closes an open blind without any earlier scene command',async t => {
  const {runtime,calls,snapshot,start,setTime} = fixture(t)
  snapshot({scene:'on'})
  await runtime.import(config)
  await runtime.arm(true)
  const restarted = start()
  t.after(() => restarted.stop())
  setTime(Date.parse('2026-07-12T20:01:00Z'))
  snapshot({scene:'off',position:100,sceneUpdated:at})
  // A queued lock write drains the startup check without asking for an evaluation.
  await restarted.changeLock({zoneId:null,feature:'day',enabled:true})
  assert.equal(calls.length,1)
  assert.equal(calls[0].target.entity_id,cover)
  assert.equal(calls[0].service_data.position,0)
})

test('resume closes the selected blind while automation is paused and clears its manual lock',async t => {
  const {runtime,calls,snapshot,coverChange,setTime,onCall} = fixture(t)
  snapshot({scene:'off',position:70,sceneUpdated:at - 300000})
  await runtime.import(config)
  await runtime.arm(true)
  setTime(at + 1000)
  coverChange(90,{context:{id:'manual',user_id:'resident'}})
  await runtime.evaluate()
  assert.equal(calls.length,1)
  assert.equal(runtime.status().summary.zones[0].blinds[0].status,'manual-lock')
  await runtime.arm(false)
  onCall(() => {throw new Error('Home Assistant: service unavailable')})
  await assert.rejects(runtime.resumeNightBlind({zoneId:'living-room',entityId:cover}),/service unavailable/)
  assert.equal(runtime.status().summary.zones[0].blinds[0].status,'manual-lock')
  onCall(undefined)
  await runtime.resumeNightBlind({zoneId:'living-room',entityId:cover})
  assert.equal(runtime.status().armed,false)
  assert.equal(calls.length,3)
  assert.equal(calls[2].service_data.position,0)
  assert.equal(runtime.status().summary.zones[0].blinds[0].lockedUntil,undefined)
})
