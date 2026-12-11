import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {once} from 'node:events'
import {createRuntime} from '../runtime.mjs'
import {createApp} from '../server.mjs'
import {sceneGroups} from '../scene-movement.mjs'
import {validateConfig} from '../configuration.mjs'
import {sceneDue} from '../web/scene-schedule.js'

const config = JSON.parse(readFileSync(new URL('../../examples/basic.json',import.meta.url)))
const enabledId = config.entities.enabledStatus
delete config.entities.enabledStatus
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
    state(entities.dayNightScene,scene,{},sceneUpdated), state(enabledId,'on'),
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
  const sensorChange = (id,value,attributes = {}) => listeners.event({data:{
    entity_id:id,
    new_state:{...state(id,value,attributes,time),last_changed:new Date(time).toISOString()},
  }})
  return {
    runtime,calls,snapshot,sceneChange,coverChange,sensorChange,start,setTime:value => {time = value},
    reject:() => {reject = true},onCall:callback => {onCall = callback},
  }
}

test('journals retain at most 1000 entries newer than 30 days on startup and as time passes',async t => {
  const temp = mkdtempSync(join(tmpdir(),'automatic-blinds-journals-'))
  const file = join(temp,'data.json')
  const day = 24 * 60 * 60 * 1000
  let clock = at
  const entries = Array.from({length:1005},(_,index) => ({at:new Date(at-index*1000).toISOString(),index}))
  entries.splice(8,0,{at:new Date(at-31*day).toISOString(),index:'expired'})
  writeFileSync(file,JSON.stringify({runs:entries,history:entries,logs:entries,manualMoves:{}}))
  const runtime = createRuntime({ha:{connect:() => () => {}},file,now:() => clock,consoleLog:() => {}})
  t.after(async () => {await runtime.stop();rmSync(temp,{recursive:true,force:true})})
  const status = runtime.status()
  const persisted = JSON.parse(readFileSync(file,'utf8'))
  for (const key of ['runs','history','logs']) {
    assert.equal(status[key].length,1000)
    assert.equal(status[key].at(-1).index,999)
    assert.deepEqual(persisted[key],status[key])
  }
  await runtime.arm(false)
  assert.equal(runtime.status().logs.length,1000)
  assert.equal(runtime.status().logs.at(-1).index,998)
  clock += 30*day
  for (const key of ['runs','history','logs']) assert.deepEqual(runtime.status()[key],[])
})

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

test('new scene modes use a shared threshold and honor an overnight deadline without sun data',async t => {
  const {runtime,calls,snapshot,setTime,sceneChange,sensorChange} = fixture(t)
  const input = structuredClone(config)
  delete input.entities.daySceneHour
  delete input.entities.nightSceneHour
  Object.assign(input.settings,{
    daySceneMode:'sun', nightSceneMode:'window', sceneSunElevation:-6,
    nightSceneEarliest:'23:30', nightSceneLatest:'00:30',
  })
  setTime(Date.parse('2026-07-12T08:00:00Z'))
  snapshot({scene:'off',elevation:-6,position:0,extra:[
    state(entities.sunStatus,'below_horizon',{elevation:-6},Date.parse('2026-07-12T08:00:00Z')),
  ]})
  await runtime.import(input)
  await runtime.arm(true)
  const sceneCalls = () => calls.filter(call => call.domain === 'input_boolean').map(call => call.service)
  assert.deepEqual(sceneCalls(),[])
  sensorChange(entities.sunStatus,'below_horizon',{elevation:-5})
  await runtime.evaluate()
  assert.deepEqual(sceneCalls(),['turn_on'])
  sceneChange('off','on')

  sensorChange(entities.sunStatus,'unavailable',{elevation:-10})
  setTime(Date.parse('2026-07-12T22:29:00Z'))
  await runtime.evaluate()
  assert.deepEqual(sceneCalls(),['turn_on'])
  setTime(Date.parse('2026-07-12T22:30:00Z'))
  await runtime.evaluate()
  assert.deepEqual(sceneCalls(),['turn_on','turn_off'])
})

test('fixed times and combined windows enforce the day and night boundaries',() => {
  const input = structuredClone(config)
  Object.assign(input.settings,{daySceneMode:'time',daySceneTime:'13:00',nightSceneMode:'time',nightSceneTime:'01:00'})
  assert.doesNotThrow(() => validateConfig(input))
  assert.equal(sceneDue(input.settings,'day','13:00'),true)
  assert.equal(sceneDue(input.settings,'day','13:01'),false)
  assert.equal(sceneDue(input.settings,'night','00:59'),false)
  assert.equal(sceneDue(input.settings,'night','01:00'),true)
  assert.equal(sceneDue(input.settings,'night','01:01'),false)
  for (const [key,value] of [['daySceneTime','02:59'],['daySceneTime','13:01'],['nightSceneTime','13:29'],['nightSceneTime','01:01']]) {
    assert.throws(() => validateConfig({...input,settings:{...input.settings,[key]:value}}),/scene schedule/)
  }
  Object.assign(input.settings,{nightSceneMode:'window',nightSceneEarliest:'23:30',nightSceneLatest:'00:30',sceneSunElevation:-6,nightSunElevation:-9})
  assert.doesNotThrow(() => validateConfig(input))
  assert.equal(sceneDue(input.settings,'night','23:29',-10),false)
  assert.equal(sceneDue(input.settings,'night','23:30',-8),false)
  assert.equal(sceneDue(input.settings,'night','23:30',-9),true)
  input.settings.nightSceneLatest = '22:30'
  assert.throws(() => validateConfig(input),/night scene schedule/)
})

test('a sunset offset remains due after midnight and uses the correct local evening',() => {
  const settings = {nightSceneMode:'solarOffset', nightSceneSolarEvent:'sunset', nightSceneOffsetMinutes:240}
  const location = {latitude:52.23,longitude:21.01}
  const evaluate = (time,utc) => sceneDue(settings,'night',time,undefined,{
    at:Date.parse(utc),location,timeZone:'Europe/Warsaw',
  })
  assert.equal(evaluate('23:30','2026-07-12T21:30:00Z'),false)
  assert.equal(evaluate('00:59','2026-07-12T22:59:00Z'),true)
  assert.equal(evaluate('01:01','2026-07-12T23:01:00Z'),false)
  assert.equal(sceneDue(settings,'night','00:59',undefined),false)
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

test('ingress saves configuration without changing control state and pauses on import',async t => {
  const {runtime,start,snapshot} = fixture(t)
  snapshot({extra:[
    state('sensor.porch_lux','11200',{friendly_name:'Porch light',unit_of_measurement:'lx',device_class:'illuminance'}),
    state('button.hidden','unknown'),
  ]})
  const server = createApp(runtime,{ingress:'127.0.0.1'})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(() => { server.close(); server.closeAllConnections() })
  const base = 'http://127.0.0.1:' + server.address().port
  const panel = await fetch(base)
  assert.equal(panel.status,200)
  assert.match(await panel.text(),/Automatic Blinds/)
  const marker = await fetch(base + '/sun-marker.js')
  assert.equal(marker.status,200)
  await marker.text()
  const catalog = await (await fetch(base + '/api/entities')).json()
  assert.deepEqual(catalog.find(entity => entity.id === 'sensor.porch_lux'),{
    id:'sensor.porch_lux',name:'Porch light',state:'11200',unit:'lx',deviceClass:'illuminance',
  })
  assert.equal(catalog.some(entity => entity.id === 'button.hidden'),false)
  assert.equal((await fetch(base + '/entity-picker.js')).status,200)
  assert.equal((await fetch(base + '/solar-schedule.js')).status,200)
  assert.equal((await fetch(base + '/scene-schedule.js')).status,200)
  const monitor = await fetch(base + '/api/conditions')
  assert.equal(monitor.status,200)
  assert.equal((await monitor.json()).forecastState,'missing')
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
  const edit = structuredClone(config)
  edit.zones[0].name = 'Renamed zone'
  const write = (method,value) => fetch(base + '/api/config',{
    method,headers:{'Content-Type':'application/json'},body:JSON.stringify(value),
  })
  assert.equal((await write('PUT',edit)).status,200)
  assert.equal(runtime.status().armed,false)
  await runtime.arm(true)
  assert.equal((await write('PUT',{})).status,400)
  const updated = structuredClone(edit)
  updated.settings.minTemp = 23
  assert.equal((await write('PUT',updated)).status,200)
  assert.equal(runtime.status().armed,true)
  assert.deepEqual(runtime.configuration().config,updated)
  const globalDraft = {settings:{...updated.settings,minTemp:26},entities:updated.entities}
  await runtime.saveZone({...updated.zones[0],name:'Zone saved in another session'})
  const editedZone = runtime.configuration().config.zones[0]
  const settingsResult = await fetch(base + '/api/config/settings',{
    method:'PUT',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({...globalDraft,zones:updated.zones}),
  })
  assert.equal(settingsResult.status,200)
  assert.deepEqual(runtime.configuration().config,{...globalDraft,zones:[editedZone]})
  assert.equal(runtime.status().armed,true)
  const invalidSettings = await fetch(base + '/api/config/settings',{
    method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({settings:{},entities:{}}),
  })
  assert.equal(invalidSettings.status,400)
  const latest = runtime.configuration().config
  const restarted = start()
  t.after(() => restarted.stop())
  assert.equal(restarted.status().armed,true)
  assert.deepEqual(restarted.configuration().config,latest)
  assert.equal((await write('POST',config)).status,200)
  assert.equal(runtime.status().armed,false)
})

test('a configured Home Assistant helper replaces the persisted main switch',async t => {
  const {runtime,calls,snapshot,sensorChange,onCall} = fixture(t)
  const input = structuredClone(config)
  input.entities.enabledStatus = enabledId
  snapshot({extra:[state(enabledId,'off')]})
  await runtime.import(input)
  assert.equal(runtime.status().armed,false)
  assert.equal(runtime.widgetView().enabledId,enabledId)

  const helperCalls = () => calls.filter(call => call.target?.entity_id === enabledId)
  const coverCalls = () => calls.filter(call => call.domain === 'cover')
  onCall(({domain,service}) => {
    if (domain === 'input_boolean') sensorChange(enabledId,service === 'turn_on' ? 'on' : 'off')
  })
  await runtime.arm(true)
  assert.equal(runtime.status().armed,true)
  assert.equal(helperCalls()[0].service,'turn_on')
  await runtime.evaluate()
  assert.ok(coverCalls().length > 0)

  await runtime.arm(false)
  assert.equal(runtime.widgetView().armed,false)
  assert.equal(helperCalls()[1].service,'turn_off')
  const before = coverCalls().length
  await runtime.evaluate()
  assert.equal(coverCalls().length,before)
  sensorChange(enabledId,'on')
  await runtime.evaluate()
  assert.equal(runtime.status().armed,true)
  assert.equal(helperCalls().length,2)
  sensorChange(enabledId,'unavailable')
  assert.equal(runtime.status().armed,false)
  assert.equal(runtime.status().automationSwitchAvailable,false)
  await assert.rejects(runtime.arm(true),/automation switch is unavailable/)

  await runtime.saveSettings({settings:config.settings,entities:config.entities})
  assert.equal(runtime.status().armed,false)
  await runtime.arm(true)
  assert.equal(runtime.status().armed,true)
  assert.equal(helperCalls().length,2)
})

test('saving a zone adds or replaces only that zone and preserves current automation state',async t => {
  const {runtime} = fixture(t)
  await runtime.import(config)
  await runtime.arm(true)
  const original = runtime.configuration().config
  const existing = original.zones[0]
  await runtime.saveZone({name:'Future room',blinds:[]})
  let saved = runtime.configuration().config
  const added = saved.zones[1]
  assert.deepEqual(saved.zones[0],existing)
  assert.equal(added.name,'Future room')
  assert.notEqual(String(added.id),String(existing.id))
  await runtime.saveConfiguration({...saved,settings:{...saved.settings,minTemp:19}})
  await runtime.saveZone({...added,name:'New name'})
  saved = runtime.configuration().config
  assert.equal(saved.settings.minTemp,19)
  assert.deepEqual(saved.zones,[existing,{...added,name:'New name'}])
  assert.equal(runtime.status().armed,true)
  await assert.rejects(runtime.saveZone({id:'missing',name:'Invalid',blinds:[]}),/Unknown zone/)
  assert.deepEqual(runtime.configuration().config,saved)
})

test('scene grouping reverses distance and supports limited, bedroom and all-at-once modes',() => {
  const blinds = [2,0,4,1,3].map(distance => ({distance}))
  const groups = (scene,settings) => sceneGroups(blinds,scene,settings).map(group => group.map(blind => blind.distance))
  assert.deepEqual(groups('day',{}),[[4,3,2,1],[0]])
  assert.deepEqual(groups('night',{sceneMaxConcurrent:2}),[[0,1],[2,3],[4]])
  assert.deepEqual(groups('day',{sceneGrouping:'bedroom'}),[[4,3,2,1],[0]])
  assert.deepEqual(groups('night',{sceneGrouping:'bedroom'}),[[0],[1,2,3,4]])
  assert.deepEqual(groups('day',{sceneGrouping:'all'}),[[4,3,2,1,0]])
})

test('day batches wait for the slowest blind and shading waits separately per zone across a restart',async t => {
  const {runtime,calls,snapshot,sceneChange,setTime,start} = fixture(t)
  const input = structuredClone(config)
  Object.assign(input.settings,{sceneMaxConcurrent:2,sunCorrectionOnlyAtQuarterHours:false})
  const near = input.zones[0]
  Object.assign(near,{bedroomDistance:1,shadeDelayMinutes:0})
  near.blinds[0].travelSeconds = 4
  const group = (id,distance,seconds) => ({
    ...near,id,bedroomDistance:distance,shadeDelayMinutes:undefined,
    blinds:seconds.map((travelSeconds,index) => ({
      ...near.blinds[0],name:id+index,entityId:`cover.${id}_${index}`,travelSeconds,
    })),
  })
  input.zones.push(group('far',4,[8,undefined]),group('middle',2,[4,6]))
  const others = position => input.zones.slice(1).flatMap(zone => zone.blinds.map(blind =>
    state(blind.entityId,position ? 'open' : 'closed',{current_position:position})))
  const targets = () => calls.map(call => call.target.entity_id)
  snapshot({scene:'off',position:0,extra:others(0)})
  await runtime.import(input)
  await runtime.arm(true)
  sceneChange('off','on')
  await runtime.evaluate()
  assert.deepEqual(targets(),['cover.far_0','cover.far_1'])
  assert.equal(runtime.status().sceneQueue.remaining,3)
  assert.equal(runtime.status().shadingHolds.find(hold => hold.zoneId === 'far').until,at+930_000)
  assert.equal(runtime.status().shadingHolds.find(hold => hold.zoneId === 'living-room').until,undefined)

  await runtime.stop()
  const restarted = start()
  t.after(() => restarted.stop())
  setTime(at+29_999)
  snapshot({scene:'on',sceneUpdated:at,position:0,extra:others(0)})
  await restarted.evaluate()
  assert.equal(calls.length,2)
  setTime(at+30_000)
  await restarted.evaluate()
  assert.deepEqual(targets(),['cover.far_0','cover.far_1','cover.middle_0','cover.middle_1'])
  setTime(at+35_999)
  await restarted.evaluate()
  assert.equal(calls.length,4)
  setTime(at+36_000)
  await restarted.evaluate()
  assert.equal(targets().at(-1),cover)
  assert.equal(restarted.status().shadingHolds.find(hold => hold.zoneId === 'living-room').until,at+40_000)

  setTime(at+39_999)
  snapshot({scene:'on',sceneUpdated:at,position:100,extra:others(100)})
  await restarted.evaluate()
  assert.equal(calls.length,5)
  setTime(at+40_000)
  await restarted.evaluate()
  assert.equal(calls.length,6)
  assert.equal(targets().at(-1),cover)
  setTime(at+929_999)
  await restarted.evaluate()
  assert.equal(targets().filter(id => id.startsWith('cover.far')).length,2)
  setTime(at+930_000)
  await restarted.evaluate()
  assert.equal(targets().filter(id => id.startsWith('cover.far')).length,4)
  assert.equal(targets().filter(id => id.startsWith('cover.middle')).length,2)
})

test('direct day shading replaces opening only when shading is due immediately',async t => {
  for (const [label,options,expected] of [
    ['zero zone delay',{},5],
    ['zero global delay',{zoneDelay:undefined,globalDelay:0},5],
    ['positive zone override',{zoneDelay:1,globalDelay:0},100],
    ['option disabled',{enabled:false},100],
    ['sun too low',{elevation:3},100],
    ['solar correction outside its quarter hour',{offset:60_000},100],
    ['shade locked',{shadeLocked:true},100],
  ]) {
    await t.test(label,async t => {
      const {runtime,calls,snapshot,sceneChange,setTime} = fixture(t)
      const input = structuredClone(config)
      const {enabled = true,zoneDelay,globalDelay,elevation,offset = 0,shadeLocked} =
        {zoneDelay:0,...options}
      Object.assign(input.settings,{shadeDirectlyOnDay:enabled,shadeDelayMinutes:globalDelay})
      input.zones[0].shadeDelayMinutes = zoneDelay
      setTime(at + offset)
      snapshot({scene:'off',position:0,elevation})
      await runtime.import(input)
      await runtime.arm(true)
      if (shadeLocked) await runtime.changeLock({zoneId:'living-room',feature:'shade',enabled:false})
      sceneChange('off','on')
      await runtime.evaluate()
      assert.deepEqual(calls.map(call => call.service_data?.position),[expected])
    })
  }
})

test('a queued day group respects shading locks changed while the earlier group moves',async t => {
  const {runtime,calls,snapshot,sceneChange,setTime} = fixture(t)
  const input = structuredClone(config)
  Object.assign(input.settings,{shadeDirectlyOnDay:true,shadeDelayMinutes:0,sceneMaxConcurrent:1})
  const near = input.zones[0]
  const farCover = 'cover.far'
  input.zones.push({...near,id:'far',bedroomDistance:2,
    blinds:[{...near.blinds[0],entityId:farCover,travelSeconds:5}]})
  snapshot({scene:'off',position:0,extra:[state(farCover,'closed',{current_position:0})]})
  await runtime.import(input)
  await runtime.arm(true)
  sceneChange('off','on')
  await runtime.evaluate()
  assert.deepEqual(calls.map(call => [call.target.entity_id,call.service_data?.position]),[[farCover,5]])

  await runtime.changeLock({zoneId:'living-room',feature:'shade',enabled:false})
  setTime(at + 5_000)
  await runtime.evaluate()
  assert.deepEqual(calls.map(call => [call.target.entity_id,call.service_data?.position]),[[farCover,5],[cover,100]])
})

test('contact blocks scheduled and manual closing, opens the blind and holds for 15 minutes after closing',async t => {
  const {runtime,calls,snapshot,sensorChange,setTime} = fixture(t)
  const input = structuredClone(config)
  const contact = 'binary_sensor.terrace_door'
  input.zones[0].blinds[0].contactSensors = [contact]
  snapshot({scene:'off',position:0,extra:[{...state(contact,'on'),last_changed:new Date(at - 60_000).toISOString()}]})
  await runtime.import(input)
  await runtime.arm(true)
  assert.deepEqual(calls.map(call => call.service_data?.position),[100])
  assert.deepEqual(await runtime.moveZone({zoneId:'living-room',action:'close'}),{accepted:0,total:1,blocked:1})
  assert.equal(runtime.status().contactProtections[0].reason,'contactOpen')
  setTime(at + 2*60*60_000)
  snapshot({scene:'off',position:100,extra:[{...state(contact,'on'),last_changed:new Date(at).toISOString()}]})
  await runtime.evaluate()
  assert.equal(calls.length,1)
  sensorChange(contact,'off')
  await runtime.evaluate()
  assert.equal(runtime.status().contactProtections[0].reason,'contactCooldown')
  setTime(at + 135*60_000 - 1)
  await runtime.evaluate()
  assert.equal(calls.length,1)
  setTime(at + 135*60_000)
  await runtime.evaluate()
  assert.deepEqual(calls.map(call => call.service_data?.position),[100,0])
})

test('enabled two-hour contact exception does not bypass other active or unavailable contacts',async t => {
  const {runtime,calls,snapshot,sensorChange,setTime} = fixture(t)
  const input = structuredClone(config)
  const [door,window] = ['binary_sensor.door','binary_sensor.window']
  Object.assign(input.zones[0],{contactSensors:[door,window],allowCloseAfterTwoHours:true})
  const contact = (id,value,changed) => ({...state(id,value),last_changed:new Date(changed).toISOString()})
  snapshot({scene:'off',position:100,extra:[contact(door,'on',at-120*60_000),contact(window,'unavailable',at)]})
  await runtime.import(input)
  await runtime.arm(true)
  assert.equal(runtime.status().contactProtections[0].reason,'contactUnknown')
  assert.equal(calls.length,0)
  sensorChange(window,'off')
  await runtime.evaluate()
  setTime(at + 15*60_000)
  await runtime.evaluate()
  assert.deepEqual(calls.map(call => call.service_data?.position),[0])
})

test('room presence holds the position or closes the blind independently of solar angle',async t => {
  const {runtime,calls,snapshot,sensorChange} = fixture(t)
  const input = structuredClone(config)
  const presence = 'binary_sensor.office_presence'
  Object.assign(input.zones[0],{presenceSensor:presence,whenPresent:'hold',whenAbsent:'close'})
  snapshot({position:100,extra:[state(presence,'on')]})
  await runtime.import(input)
  await runtime.arm(true)
  await runtime.evaluate()
  assert.equal(calls.length,0)
  assert.equal(runtime.status().summary.zones[0].blinds[0].reason,'presenceHold')
  sensorChange(presence,'off')
  await runtime.evaluate()
  assert.deepEqual(calls.map(call => call.service_data?.position),[0])
})

test('outdoor protection retracts on gusts, blocks a manual extension, and waits for valid wind data',async t => {
  const {runtime,calls,snapshot,sensorChange} = fixture(t)
  const input = structuredClone(config)
  Object.assign(input.zones[0],{outdoor:true,windMax:42,windRetract:'closed'})
  snapshot({scene:'on',position:100,extra:[
    state(entities.weather,'windy',{wind_speed:8,wind_gust_speed:12,wind_speed_unit:'m/s'}),
  ]})
  await runtime.import(input)
  await runtime.arm(true)
  assert.deepEqual(calls.map(call => call.service_data?.position),[0])
  assert.equal(runtime.status().windProtections[0].wind,43.2)
  assert.deepEqual(await runtime.moveZone({zoneId:'living-room',action:'open'}),{accepted:0,total:1,windBlocked:1})
  sensorChange(entities.weather,'unavailable')
  await runtime.evaluate()
  assert.equal(runtime.status().windProtections[0].reason,'windUnavailable')
  assert.deepEqual(await runtime.moveZone({zoneId:'living-room',action:'open'}),{accepted:0,total:1,windBlocked:1})
  assert.equal(calls.length,1)
  sensorChange(entities.weather,'sunny',{wind_speed:10,wind_speed_unit:'km/h'})
  await runtime.evaluate()
  assert.equal(runtime.status().windProtections.length,0)
})

test('wind protection leaves an open-contact interlock in control if their targets conflict',async t => {
  const {runtime,calls,snapshot} = fixture(t)
  const input = structuredClone(config)
  const contact = 'binary_sensor.terrace'
  Object.assign(input.zones[0],{outdoor:true,windMax:40,windRetract:'closed',contactSensors:[contact]})
  snapshot({scene:'on',position:0,extra:[state(contact,'on'),state(entities.weather,'windy',{
    wind_speed:50,wind_speed_unit:'km/h',
  })]})
  await runtime.import(input)
  await runtime.arm(true)
  assert.deepEqual(calls.map(call => call.service_data?.position),[100])
  assert.deepEqual(await runtime.moveZone({zoneId:'living-room',action:'close'}),{accepted:0,total:1,blocked:1})
})

test('a very loud opening gets its own batch even with all-at-once day grouping',async t => {
  const {runtime,calls,snapshot,sceneChange,setTime} = fixture(t)
  const input = structuredClone(config)
  input.settings.sceneGrouping = 'all'
  const first = input.zones[0].blinds[0]
  Object.assign(first,{veryLoud:true,travelSeconds:5})
  const quietCover = 'cover.quiet'
  input.zones[0].blinds.push({...first,entityId:quietCover,veryLoud:false})
  snapshot({scene:'off',position:0,extra:[state(quietCover,'closed',{current_position:0})]})
  await runtime.import(input)
  await runtime.arm(true)
  sceneChange('off','on')
  await runtime.evaluate()
  assert.deepEqual(calls.map(call => call.target.entity_id),[cover])
  setTime(at + 4_999)
  await runtime.evaluate()
  assert.equal(calls.length,1)
  setTime(at + 5_000)
  await runtime.evaluate()
  assert.deepEqual(calls.map(call => call.target.entity_id),[cover,quietCover])
})

test('night scene starts with the bedroom and automatically releases the next group',async t => {
  const temp = mkdtempSync(join(tmpdir(),'automatic-blinds-scene-timer-'))
  const start = Date.now()
  const evening = Date.parse('2026-07-12T19:15:00Z')
  const now = () => evening+Date.now()-start
  const input = structuredClone(config)
  input.settings.sceneGrouping = 'bedroom'
  input.zones[0].bedroomDistance = 3
  const bedroom = 'cover.bedroom_window'
  input.zones.push({id:'bedroom',name:'Bedroom',isBedroom:true,blinds:[
    {name:'Window',entityId:bedroom,travelSeconds:1,positionInversed:true},
  ]})
  const movements = []
  let listeners
  let completed
  const secondGroup = new Promise(resolve => {completed = resolve})
  const ha = {connect(next) {listeners = next;return () => {}},call:async (_,payload) => {
    movements.push({entity:payload.target.entity_id,at:now()})
    if (movements.length === 2) completed()
  }}
  const runtime = createRuntime({ha,file:join(temp,'app.json'),now,consoleLog:() => {}})
  t.after(async () => {await runtime.stop();rmSync(temp,{recursive:true,force:true})})
  listeners.snapshot([
    state(entities.dayNightScene,'on'),state(enabledId,'on'),
    state(cover,'open',{current_position:100}),state(bedroom,'open',{current_position:100}),
  ],'Europe/Warsaw')
  await runtime.import(input)
  await runtime.arm(true)
  listeners.event({data:{entity_id:entities.dayNightScene,old_state:state(entities.dayNightScene,'on'),
    new_state:state(entities.dayNightScene,'off',{},now())}})
  await runtime.evaluate()
  assert.deepEqual(movements.map(movement => movement.entity),[bedroom])
  let timeout
  try {
    await Promise.race([secondGroup,new Promise((_,reject) => {
      timeout = setTimeout(() => reject(new Error('Next scene group did not start')),3000)
    })])
    assert.deepEqual(movements.map(movement => movement.entity),[bedroom,cover])
    assert.ok(movements[1].at-movements[0].at >= 1000)
  } finally {clearTimeout(timeout)}
})

test('zone and global locks gate independent day, night and shading actions',async t => {
  const {runtime,calls,snapshot,sceneChange,setTime} = fixture(t)
  const multiple = structuredClone(config)
  multiple.zones.push({
    ...multiple.zones[0],id:'second',name:'Second',
    blinds:[{name:'Second',entityId:'cover.second_window'}],
  })
  snapshot({scene:'off',position:0,extra:[state('cover.second_window','closed',{current_position:100})]})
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
        state(enabledId,'on'),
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

test('room rules combine inverted sensors and qualify presence and absence separately',async t => {
  const {runtime,snapshot,sensorChange,setTime} = fixture(t)
  const input = structuredClone(config)
  const motion = 'binary_sensor.motion'
  const inverted = 'binary_sensor.inverted'
  Object.assign(input.zones[0],{presenceSensors:[motion,inverted],invertedPresenceSensors:[inverted],
    presenceMinutes:2,absenceMinutes:5,whenPresent:'open',whenAbsent:'close'})
  const sensor = (id,value,changed) => ({...state(id,value),last_changed:new Date(changed).toISOString()})
  snapshot({extra:[sensor(motion,'off',at-60_000),sensor(inverted,'off',at-60_000)]})
  await runtime.import(input)
  const room = () => runtime.status().roomConditions[0]
  assert.equal(room().reason,'presencePending')
  setTime(at+60_000)
  assert.equal(room().reason,'presenceOpen')
  sensorChange(inverted,'on')
  assert.equal(room().reason,'absencePending')
  setTime(at+6*60_000)
  assert.equal(room().reason,'presenceClose')
  sensorChange(motion,'unavailable')
  assert.equal(room().reason,'presenceUnknown')
})

test('simulation evaluates draft cloud thresholds without storing data or dispatching commands',async t => {
  const {runtime,snapshot,calls} = fixture(t)
  await runtime.import(config)
  snapshot({extra:[state(entities.weather,'cloudy',{cloud_coverage:90})]})
  await runtime.evaluate()
  const before = runtime.status()
  const sent = calls.length
  const zone = {...config.zones[0],cloudMax:60}
  const live = runtime.simulate({zone})
  assert.equal(live.weather.cloud,90)
  assert.equal(live.zones[0].sunInWindow,'cloudAbove')
  const scenario = runtime.simulate({zone,force:true,overrides:{scene:'day',cloud:10,condition:'sunny',lightOverride:'bright'}})
  assert.equal(scenario.zones[0].shade,true)
  assert.ok(scenario.zones[0].blinds[0].target > 0)
  assert.deepEqual(runtime.status(),before)
  assert.equal(calls.length,sent)
})
