import {createHash} from 'node:crypto'
import {mkdirSync, readFileSync, renameSync, writeFileSync} from 'node:fs'
import {dirname} from 'node:path'
import {AutomaticBlinds, MANUAL_LOCK_MS, isSceneCommand, fromDevicePosition, toDevicePosition} from './core.mjs'
import {asCelsius,createConditionsMonitor,currentWeather,lightAssessment,measuredWind} from './conditions.mjs'
import {contactProtection,outdoorProtection,roomPolicies,presenceSensors} from './room-rules.mjs'
import {coverMovement, isCommandMovement} from './cover-movement.mjs'
import {exportConfig, validateConfig} from './configuration.mjs'
import {bedroomDistance,DEFAULT_TRAVEL_SECONDS,sceneGroups,shadeDelayMinutes} from './scene-movement.mjs'

const PICKER_ENTITY_DOMAINS = new Set(['sensor','binary_sensor','cover','sun','weather','input_boolean','input_datetime','person','device_tracker'])
const RECORD_LIMIT = 1000
const RECORD_AGE = 30 * 24 * 60 * 60 * 1000
const RECORD_TYPES = ['runs','history','logs']
const sceneState = state => state === 'on' || state === 'off'
const sceneEpochFor = state => state?.last_changed ?? state?.last_updated ?? state?.state
const nightEpochFor = state => state?.state === 'off' ? sceneEpochFor(state) : undefined
const NIGHT_RETRY_INTERVAL = 90_000
const NIGHT_RETRY_BACKOFF = 10 * 60_000
const NIGHT_QUICK_ATTEMPTS = 3

const lockFeatures = new Set(['enabled','day','night','shade'])
const pauseReasons = new Set(['service','cleaning','other'])
const pauseHours = new Set([0,4,8,24])

function readLockChange(value) {
  if (!value || typeof value !== 'object' ||
      (value.zoneId !== null && typeof value.zoneId !== 'string')) {
    throw new Error('Expected a global or zone lock scope.')
  }
  if (lockFeatures.has(value.feature) && typeof value.enabled === 'boolean') return value
  if (pauseHours.has(value.hours) && (value.hours === 0 || pauseReasons.has(value.reason))) return value
  throw new Error('Invalid automation lock or temporary pause.')
}

export function createRuntime({ha, file, now = Date.now, consoleLog = console.log}) {
  mkdirSync(dirname(file), {recursive:true})
  const data = {config:null, armed:false, manualMoves:{}, summary:null, scenePlan:null, sceneBusyUntil:0, dayProgress:null, runs:[], history:[], logs:[], locks:{global:{},zones:[]}}
  try {
    const saved = JSON.parse(readFileSync(file, 'utf8'))
    Object.assign(data,saved)
    if (!Object.hasOwn(saved,'manualMoves')) data.summary = null
    delete data.commands
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  let config = data.config && validateConfig(data.config)
  const indexBlinds = value => new Map(value?.zones.flatMap(zone => zone.blinds).map(blind => [blind.entityId,blind]))
  let blinds = indexBlinds(config)
  const revision = value => value ? createHash('sha256').update(JSON.stringify(value)).digest('hex') : null
  let configRevision = revision(data.config)
  let location = null
  let states = new Map()
  let connected = false
  let timeZone = 'UTC'
  let clock
  let queue = Promise.resolve()
  let timer
  let manualExpiryTimer
  let sceneTimer
  let stopped = false
  let storageError = null
  let connectionError = null
  let nextRecordExpiry = -Infinity
  let recordsDirty = false

  function automationSwitchAvailable() {
    const id = config?.entities.enabledStatus
    return id ? connected && sceneState(states.get(id)?.state) : undefined
  }

  function isArmed() {
    const id = config?.entities.enabledStatus
    return !storageError && (id ? connected && states.get(id)?.state === 'on' : data.armed)
  }

  const conditions = createConditionsMonitor({ha,now,config:() => config,states:() => states,connected:() => connected})
  const configuredBlinds = () => config?.zones.flatMap(zone => zone.blinds.map(blind => ({zone,blind}))) ?? []
  function contactFor(entityId,timestamp) {
    for (const zone of config?.zones ?? []) {
      const blind = zone.blinds.find(blind => blind.entityId === entityId)
      if (blind) return contactProtection(zone,blind,states,timestamp)
    }
  }

  const windReading = () => connected && config ? measuredWind(config.entities,states) : undefined

  function windFor(entityId) {
    const zone = config?.zones.find(zone => zone.outdoor && zone.blinds.some(blind => blind.entityId === entityId))
    if (zone) return outdoorProtection(zone,windReading())
  }

  function movementBlock(entityId,target,timestamp) {
    const contact = contactFor(entityId,timestamp)
    if (contact && target > 0) return 'contactBlocked'
    const wind = windFor(entityId)
    if (wind && target !== wind.target && !contact?.open) return 'windBlocked'
  }

  function solarWeather(weather,timestamp,configuration = config) {
    const lightFor = weather.lightOverride || configuration.settings.usePorchForShading ?
      threshold => weather.lightOverride ?? lightAssessment(weather.points,threshold,timestamp).state : undefined
    return {temperature:weather.temperature,lux:weather.lux,wind:weather.wind,cloud:weather.cloud,condition:weather.condition,lightFor}
  }

  function hasImmediateRules() {
    return config?.zones.some(zone => zone.outdoor || presenceSensors(zone).length || zone.contactSensors?.length ||
      zone.blinds.some(blind => blind.contactSensors?.length))
  }

  function allowScope(scope,feature,timestamp) {
    return scope?.enabled !== false && scope?.[feature] !== false && !(scope?.pause?.until > timestamp)
  }

  function roomRuleAllowed(zone,scene,timestamp,configuration = config,input = states) {
    const feature = scene === 'night' ? 'night' : 'shade'
    return zone.enabled !== false && allowScope(data.locks.global,feature,timestamp) &&
      allowScope(zoneLock(zone),feature,timestamp) &&
      (!configuration.entities.enabledStatus || input.get(configuration.entities.enabledStatus)?.state === 'on')
  }

  function pruneRecords() {
    const timestamp = now()
    if (timestamp < nextRecordExpiry) return false
    nextRecordExpiry = Infinity
    let changed = false
    for (const key of RECORD_TYPES) {
      const current = data[key]
      const entries = current.filter(entry => Date.parse(entry?.at) + RECORD_AGE > timestamp).slice(0,RECORD_LIMIT)
      if (entries.length !== current.length) {
        data[key] = entries
        changed = true
      }
      for (const entry of entries) nextRecordExpiry = Math.min(nextRecordExpiry,Date.parse(entry.at)+RECORD_AGE)
    }
    recordsDirty ||= changed
    return changed
  }

  function save() {
    pruneRecords()
    try {
      writeFileSync(file + '.tmp', JSON.stringify(data), {mode:0o600})
      renameSync(file + '.tmp', file)
      storageError = null
      recordsDirty = false
    } catch (error) {
      data.armed = false
      storageError = error.message
      throw error
    }
  }

  let recovered = pruneRecords()
  for (const entry of data.history) {
    if (entry.status !== 'pending') continue
    entry.status = 'unknown'
    recovered = true
  }
  if (recovered) save()

  function record(key, entry) {
    data[key].unshift(entry)
    if (data[key].length > RECORD_LIMIT) data[key].length = RECORD_LIMIT
    nextRecordExpiry = Math.min(nextRecordExpiry,Date.parse(entry.at)+RECORD_AGE)
  }

  function log(level, source, message) {
    const entry = {at:new Date(now()).toISOString(), level, source, message}
    record('logs', entry)
    consoleLog(JSON.stringify(entry))
  }

  function enqueue(task) {
    const next = queue.then(task)
    queue = next.catch(error => {
      log('error', 'app', error.message)
    })
    return next
  }

  function zoneLock(zone) {
    return data.locks.zones.find(entry => entry.id === String(zone.id))?.scope
  }

  function nightCorrectionsFor(epoch,at) {
    if (!isArmed() || epoch === undefined) return new Set()
    const attempts = new Map()
    for (const entry of data.history) {
      if (entry.nightEpoch !== epoch || !['scene-change','scene-retry','night-recovery','night-manual-expiry','night-resume'].includes(entry.trigger) ||
          (entry.status === 'preview' || entry.error === 'contactBlocked')) continue
      const time = Date.parse(entry.sentAt ?? entry.at)
      if (!Number.isFinite(time)) continue
      const manualAt = data.manualMoves[entry.entityId]
      if (manualAt !== undefined && time < manualAt + MANUAL_LOCK_MS) continue
      const attempt = attempts.get(entry.entityId)
      attempts.set(entry.entityId,attempt ? {count:attempt.count + 1,last:Math.max(attempt.last,time)} : {count:1,last:time})
    }
    return new Set([...blinds.keys()].filter(id => {
      const attempt = attempts.get(id)
      const interval = attempt?.count >= NIGHT_QUICK_ATTEMPTS ? NIGHT_RETRY_BACKOFF : NIGHT_RETRY_INTERVAL
      return !attempt || at - attempt.last >= interval
    }))
  }

  function endpointService(id,target) {
    const features = states.get(id)?.attributes?.supported_features
    if (!Number.isFinite(features) || (features & 4)) return undefined
    if (target === 0 && (features & 1)) return 'open_cover'
    if (target === 100 && (features & 2)) return 'close_cover'
  }

  function directMovement(blind,target,{at,trigger,reason,nightEpoch}) {
    const state = states.get(blind.entityId)
    const raw = state?.attributes?.current_position
    const features = state?.attributes?.supported_features
    const available = state && !['unknown','unavailable'].includes(state.state)
    const canSetPosition = features === undefined || Boolean(features & 4)
    const service = trigger === 'night-resume' && (features & 2) ? 'close_cover' : endpointService(blind.entityId,target)
    const error = !available ? 'Blind is unavailable.' :
      !canSetPosition && !service ? 'Blind does not support this movement.' : undefined
    return {
      at, trigger, reason, nightEpoch, entityId:blind.entityId, name:blind.name,
      previous:Number.isFinite(raw) ? fromDevicePosition(blind,raw) : undefined,
      target, position:toDevicePosition(blind,target), service,
      status:error ? 'error' : 'pending', error,
    }
  }

  async function enforceProtections(timestamp) {
    if (!isArmed()) return
    const wind = windReading()
    const entries = configuredBlinds().flatMap(({zone,blind}) => {
      const contact = contactProtection(zone,blind,states,timestamp)
      const outdoor = outdoorProtection(zone,wind)
      const safety = contact?.open ? {target:0,trigger:'contact',reason:contact.reason} :
        outdoor?.reason === 'windRetractActive' && (outdoor.target === 0 || !contact) ?
          {target:outdoor.target,trigger:'wind',reason:outdoor.reason} : undefined
      if (!safety) return []
      const {target,trigger,reason} = safety
      const state = states.get(blind.entityId)
      const position = state?.attributes?.current_position
      const desired = target === 0 ? 'open' : 'closed'
      const movingToward = target === 0 ? 'opening' : 'closing'
      const movingAway = target === 0 ? 'closing' : 'opening'
      if (state?.state === movingToward || (state?.state !== movingAway && (Number.isFinite(position) ?
          fromDevicePosition(blind,position) === target : state?.state === desired))) return []
      if (data.history.some(entry => entry.entityId === blind.entityId && entry.trigger === trigger &&
          entry.target === target && !['contactBlocked','windBlocked'].includes(entry.error) &&
          timestamp - Date.parse(entry.at) < (state?.state === movingAway ? 8_000 : 60_000))) return []
      return [directMovement(blind,target,{at:new Date(timestamp).toISOString(),trigger,reason})]
    })
    for (const entry of entries) record('history',entry)
    await sendEntries(entries)
  }

  function scenePlanMatches(plan,state) {
    return state?.state === (plan.scene === 'day' ? 'on' : 'off') && plan.epoch === sceneEpochFor(state)
  }

  function shadeHolds(at,state,configuration = config) {
    const holds = new Map()
    if (state?.state !== 'on') return holds
    const plan = data.scenePlan
    if (plan?.scene === 'day' && scenePlanMatches(plan,state)) {
      for (const entry of plan.groups.flat()) holds.set(entry.zoneId,{})
    }
    const epoch = sceneEpochFor(state)
    const progress = data.dayProgress?.epoch === epoch ? data.dayProgress : undefined
    // A snapshot without a recorded day scene can only provide the helper's transition time.
    const transition = Date.parse(epoch)
    for (const zone of configuration.zones) {
      const id = String(zone.id)
      if (!zone.blinds.length) continue
      const completedAt = progress && Object.hasOwn(progress.ends,id) ? progress.ends[id] : transition
      const minutes = shadeDelayMinutes(zone,configuration.settings)
      const until = completedAt + minutes*60_000
      if (!holds.has(id) && until > at) holds.set(id,{until})
    }
    return holds
  }

  function scheduleSceneGroup() {
    clearTimeout(sceneTimer)
    if (stopped || !connected || !isArmed() || !data.scenePlan?.groups.length) return
    sceneTimer = setTimeout(() => enqueue(advanceScenePlan),Math.max(0,data.sceneBusyUntil-now()))
    sceneTimer.unref()
  }

  function sceneMovementAllowed(zone,scene,timestamp) {
    return zone.enabled !== false && !(scene === 'day' && zone.isBedroom) &&
      allowScope(data.locks.global,scene,timestamp) && allowScope(zoneLock(zone),scene,timestamp)
  }

  function sceneMovement(entry,plan,timestamp,engine,rules) {
    const index = config.zones.findIndex(zone => String(zone.id) === entry.zoneId)
    const zone = config.zones[index]
    const blind = zone?.blinds.find(blind => blind.entityId === entry.entityId)
    if (!blind || !sceneMovementAllowed(zone,plan.scene,timestamp) ||
        (config.entities.enabledStatus && states.get(config.entities.enabledStatus)?.state !== 'on')) return
    const manualAt = data.manualMoves[entry.entityId]
    if (manualAt > plan.startedAt || (plan.scene === 'night' && manualAt + MANUAL_LOCK_MS > timestamp)) return
    const policy = rules.get(entry.zoneId)
    if (policy?.hold || (policy?.target !== undefined && !roomRuleAllowed(zone,plan.scene,timestamp))) return
    const shade = engine?.directDayShade(zone,index,plan.startedAt,blind)
    const target = policy?.target ?? (plan.scene === 'day' ? shade?.target ?? 0 : 100)
    if (windFor(blind.entityId) || movementBlock(blind.entityId,target,timestamp)) return
    const reason = policy?.target !== undefined ? policy.reason : shade ? 'Day scene: direct shading · ' + shade.reason :
      target !== entry.target ? plan.scene === 'day' ? 'Day scene: opening' : 'Night scene: target is fully closed' : entry.reason
    const current = directMovement(blind,target,{...entry,reason})
    if ((shade || policy?.target !== undefined) && current.previous === target) return
    return {...entry,...current,service:target === entry.target ? entry.service ?? current.service : current.service,
      at:new Date(timestamp).toISOString(),travelSeconds:blind.travelSeconds ?? DEFAULT_TRAVEL_SECONDS}
  }

  async function advanceScenePlan() {
    clearTimeout(sceneTimer)
    const plan = data.scenePlan
    if (!plan || stopped || !connected || !isArmed() || !config) return
    if (!scenePlanMatches(plan,states.get(config.entities.dayNightScene))) {
      data.scenePlan = null
      save()
      return
    }
    if (data.sceneBusyUntil > now()) {
      scheduleSceneGroup()
      return
    }
    while (!stopped && connected && isArmed() && plan.groups.length && data.sceneBusyUntil <= now() &&
        scenePlanMatches(plan,states.get(config.entities.dayNightScene))) {
      const timestamp = now()
      const weather = conditions.measured()
      const engine = plan.scene === 'day' && config.settings.shadeDirectlyOnDay ?
        new AutomaticBlinds(config,() => timestamp,undefined,states,clock,undefined,
          {global:data.locks.global,zones:config.zones.map(zoneLock)},undefined,undefined,undefined,
          config.settings.usePorchForShading ? weather.light.state : undefined,location,solarWeather(weather,timestamp)) : undefined
      const rules = roomPolicies(config,states,weather,timestamp)
      const movements = plan.groups.shift().map(entry => sceneMovement(entry,plan,timestamp,engine,rules)).filter(Boolean)
      if (!movements.length) continue
      const pending = movements.filter(entry => entry.status === 'pending')
      const previous = data.dayProgress?.ends ?? {}
      const estimate = entry => (entry.sentAt ? Date.parse(entry.sentAt) : timestamp) +
        (entry.previous === entry.target ? 0 : entry.travelSeconds*1000)
      function updateTiming(entries) {
        data.sceneBusyUntil = Math.max(timestamp,...entries.map(estimate))
        if (plan.scene === 'day') {
          const ends = new Map(Object.entries(previous))
          for (const entry of entries) {
            ends.set(entry.zoneId,Math.max(ends.get(entry.zoneId) ?? 0,estimate(entry)))
          }
          data.dayProgress = {epoch:plan.epoch,ends:Object.fromEntries(ends)}
        }
      }
      // Persist the estimated completion before dispatch so a restart respects movements already in flight.
      updateTiming(pending)
      for (const entry of movements) record('history',entry)
      save()
      await sendEntries(movements)
      updateTiming(pending.filter(entry => entry.status === 'accepted' || entry.status === 'unknown'))
    }
    if (!plan.groups.length) data.scenePlan = null
    save()
    scheduleSceneGroup()
  }

  async function queueScene(scene,state,entries,timestamp) {
    const zoneByBlind = new Map(config.zones.flatMap(zone => zone.blinds.map(blind => [blind.entityId,zone])))
    const movements = entries.map(entry => {
      const zone = zoneByBlind.get(entry.entityId)
      return {...entry,zoneId:String(zone.id),distance:bedroomDistance(zone),
        veryLoud:zone.veryLoud || blinds.get(entry.entityId)?.veryLoud}
    })
    const epoch = sceneEpochFor(state)
    const groups = sceneGroups(movements,scene,config.settings)
    data.scenePlan = groups.length ? {scene,epoch,startedAt:timestamp,groups} : null
    if (scene === 'day' && data.dayProgress?.epoch !== epoch) data.dayProgress = {epoch,ends:{}}
    save()
    await advanceScenePlan()
  }

  function evaluate(configuration,input,weather,timestamp,{scene,nightCorrections,previous,logger,force} = {}) {
    let reportValue = previous
    const store = {get:() => reportValue,set:(_key,value) => {reportValue = value}}
    const locks = {global:data.locks.global,zones:configuration.zones.map(zoneLock)}
    const seenScene = input.get(configuration.entities.dayNightScene)
    const engine = new AutomaticBlinds(
      configuration,() => timestamp,store,input,clock,logger,locks,data.manualMoves,nightCorrections,
      shadeHolds(timestamp,seenScene,configuration),
      weather.lightOverride ?? (configuration.settings.usePorchForShading ? weather.light.state : undefined),
      location,solarWeather(weather,timestamp,configuration),
    )
    const commands = scene ? engine.onSceneChange(scene) : force ? engine.previewCurrentScene() : engine.onScheduleEvent()
    const summary = {...reportValue,armed:isArmed()}
    const managed = new Map()
    const rules = roomPolicies(configuration,input,weather,timestamp)
    for (const [index,zone] of configuration.zones.entries()) {
      const policy = rules.get(String(zone.id))
      const wind = outdoorProtection(zone,weather.wind)
      for (const [blindIndex,blind] of zone.blinds.entries()) {
        const protection = contactProtection(zone,blind,input,timestamp)
        const report = summary.zones?.[index]?.blinds[blindIndex]
        if (protection && report) {
          Object.assign(report,{status:'waiting',target:protection.open ? 0 : undefined,reason:protection.reason})
        } else if (wind && report) {
          Object.assign(report,{status:'waiting',target:wind.target,reason:wind.reason})
        }
        if (!policy?.hold && policy?.target === undefined) continue
        managed.set(blind.entityId,{policy,protection:protection ?? wind,blind,report,zone})
      }
    }
    return {summary,commands,managed,rules}
  }

  function simulate(value) {
    if (!connected || !config) throw new Error('Home Assistant connection and configuration required.')
    const {zone,overrides = {}} = value ?? {}
    const previewId = zone?.id ?? String(Math.max(0,...config.zones.map(item => Number(item.id) || 0)) + 1)
    const previewZone = zone && {...zone,id:previewId}
    const matchesZone = item => String(item.id) === String(previewId)
    const configuration = previewZone ? validateConfig({...exportConfig(config),zones:config.zones.some(matchesZone) ?
      config.zones.map(item => matchesZone(item) ? previewZone : item) : [...config.zones,previewZone]}) : config
    const limits = {temperature:[-100,100],wind:[0,500],lux:[0,1000000],cloud:[0,100]}
    for (const [key,reading] of Object.entries(overrides)) {
      if (key === 'lightOverride' && ['bright','dim','variable','settling','missing'].includes(reading)) continue
      if (key === 'condition' && ['sunny','partlycloudy','cloudy','rainy'].includes(reading)) continue
      if (key === 'scene' && ['day','night'].includes(reading)) continue
      const range = limits[key]
      if (!Array.isArray(range) || !Number.isFinite(reading) || reading < range[0] || reading > range[1]) {
        throw new Error('Invalid simulation override: ' + key)
      }
    }
    const timestamp = now()
    const input = new Map(states)
    if (overrides.scene) input.set(configuration.entities.dayNightScene,{state:overrides.scene === 'day' ? 'on' : 'off'})
    if (!sceneState(input.get(configuration.entities.dayNightScene)?.state)) throw new Error('Day/night scene unavailable.')
    if (overrides.condition && configuration.entities.weather) {
      input.set(configuration.entities.weather,{...input.get(configuration.entities.weather),state:overrides.condition})
    }
    const weather = {...conditions.measured(),...overrides}
    if (overrides.lux !== undefined) {
      weather.points = [2,1,0].map(minutes => ({at:timestamp - minutes*60_000,lux:overrides.lux}))
      weather.light = lightAssessment(weather.points,weather.threshold,timestamp)
    }
    if (overrides.lightOverride) weather.light = {...weather.light,state:overrides.lightOverride}
    const {summary,commands,managed,rules} = evaluate(configuration,input,weather,timestamp,{
      force:value?.force === true,
      nightCorrections:value?.force === true ? new Set(configuration.zones.flatMap(item => item.blinds.map(blind => blind.entityId))) :
        nightCorrectionsFor(nightEpochFor(input.get(configuration.entities.dayNightScene)),timestamp),
    })
    for (const [entityId,{policy,protection,report,zone,blind}] of managed) {
      if (protection || !report) continue
      const activeScene = input.get(configuration.entities.dayNightScene)?.state === 'off' ? 'night' : 'day'
      if (policy.hold) {
        Object.assign(report,{target:undefined,reason:policy.reason,status:'waiting'})
        continue
      }
      if (!roomRuleAllowed(zone,activeScene,timestamp,configuration,input)) continue
      if (commands.some(isSceneCommand)) continue
      if (data.manualMoves[entityId] + MANUAL_LOCK_MS > timestamp) {
        Object.assign(report,{target:policy.target,reason:'manual-lock',status:'manual-lock'})
        continue
      }
      const queued = data.scenePlan?.groups.some(group => group.some(entry => entry.entityId === entityId))
      const entry = directMovement(blind,policy.target,{at:summary.at,trigger:'room-rule',reason:policy.reason})
      Object.assign(report,{target:policy.target,reason:queued ? 'diagnosticSceneQueue' : entry.error ?? policy.reason,
        status:queued ? 'waiting' : report.position === policy.target ? 'in-target' : entry.error ? 'error' : 'command'})

    }
    const lightFor = solarWeather(weather,timestamp,configuration).lightFor
    const light = previewZone?.brightnessMin !== undefined && lightFor && !weather.lightOverride ?
      lightAssessment(weather.points,previewZone.brightnessMin,timestamp) : weather.light
    return {result:summary.result,scene:summary.scene,armed:isArmed(),
      weather:{temperature:weather.temperature,wind:weather.wind,lux:weather.lux,cloud:weather.cloud,
        condition:weather.condition,light},
      zones:configuration.zones.flatMap((item,index) => zone && !matchesZone(item) ? [] :
        [{...summary.zones[index],room:rules.get(String(item.id))}]),
    }
  }

  async function run(trigger, scene, summaryOnly = false) {
    if (!connected || !config) return
    const timestamp = now()
    if (!summaryOnly) await enforceProtections(timestamp)
    if (!scene && !summaryOnly && data.scenePlan) await advanceScenePlan()
    const seenScene = states.get(config.entities.dayNightScene)
    if (!sceneState(seenScene?.state)) return
    if (scene && data.scenePlan && !scenePlanMatches(data.scenePlan,seenScene)) {
      data.scenePlan = null
      clearTimeout(sceneTimer)
    }
    const nightEpoch = nightEpochFor(seenScene)
    const nightCorrections = scene || data.scenePlan ? new Set() : nightCorrectionsFor(nightEpoch,timestamp)
    const {summary,commands,managed} = evaluate(config,states,conditions.measured(),timestamp,{
      scene, nightCorrections, previous:data.summary, logger:(source,message) => log('debug',source,message),
    })
    data.summary = summary
    if (summaryOnly) {save();return}
    record('runs', summary)
    const entries = commands.flatMap(command => {
      const scene = isSceneCommand(command)
      const {payload} = command
      const entityId = scene ? payload.entity_id : payload.target.entity_id
      const decision = summary.zones.flatMap(zone => zone.blinds).find(blind => blind.entityId === entityId)
      const nightCommand = !scene && decision?.target === 100 && nightEpoch !== undefined
      const followingUp = nightCommand && trigger === 'schedule'
      const manualAt = data.manualMoves[entityId]
      const afterManual = followingUp && manualAt !== undefined && manualAt + MANUAL_LOCK_MS <= timestamp
      const nativeClose = nightCommand && followingUp && (states.get(entityId)?.attributes?.supported_features & 2)
      const source = afterManual ? 'night-manual-expiry' : followingUp ? 'scene-retry' : trigger
      const target = scene ? undefined : fromDevicePosition(blinds.get(entityId),payload.data.position)
      if (!scene && (managed.has(entityId) || windFor(entityId) || movementBlock(entityId,target,timestamp))) return []
      return [{
        at:summary.at, trigger:source, entityId,
        nightEpoch:nightCommand ? nightEpoch : undefined,
        service:nativeClose ? 'close_cover' : !scene ? endpointService(entityId,target) : undefined,
        name:decision?.name, previous:decision?.position,
        target,
        position:scene ? undefined : payload.data.position,
        scene:scene ? payload.command : undefined,
        reason:scene ? summary.result : decision?.reason,
        status:isArmed() ? 'pending' : 'preview',
      }]
    })
    const queued = new Set(data.scenePlan?.groups.flat().map(entry => entry.entityId))
    for (const [entityId,{policy,protection,blind,report,zone}] of managed) {
      if (protection) continue
      const {target,reason} = policy
      if (target === undefined) {
        if (report) Object.assign(report,{target,reason,status:'waiting'})
        continue
      }
      if (queued.has(entityId) ||
          data.manualMoves[entityId] + MANUAL_LOCK_MS > timestamp ||
          entries.some(entry => entry.scene)) continue
      const activeScene = seenScene.state === 'on' ? 'day' : 'night'
      if (!roomRuleAllowed(zone,activeScene,timestamp) || (scene && !sceneMovementAllowed(zone,scene,timestamp))) continue
      if (report) Object.assign(report,{target,reason,status:'waiting'})
      const entry = directMovement(blind,target,{at:summary.at,trigger:scene ? 'scene-change' : 'room-rule',reason})
      if (entry.previous === target || (entry.previous === undefined &&
          states.get(entityId)?.state === (target === 0 ? 'open' : 'closed'))) {
        if (report) report.status = 'in-target'
        continue
      }
      if (!scene && data.history.some(prior => prior.entityId === entityId && prior.target === target &&
          ['accepted','unknown','error'].includes(prior.status) && timestamp - Date.parse(prior.at) < 60_000)) continue
      if (!isArmed()) entry.status = 'preview'
      if (report && ['pending','preview'].includes(entry.status)) report.status = 'command'
      entries.push(entry)
    }
    summary.commands = entries.length
    if (isArmed() && scene) {
      await queueScene(scene,seenScene,entries,timestamp)
      return
    }
    const nightEntries = isArmed() ? entries.filter(entry => entry.nightEpoch !== undefined) : []
    if (nightEntries.length) await queueScene('night',seenScene,nightEntries,timestamp)
    const immediate = nightEntries.length ? entries.filter(entry => entry.nightEpoch === undefined) : entries
    for (const entry of immediate) record('history', entry)
    save()
    if (isArmed()) await sendEntries(immediate)
  }

  async function sendEntries(entries) {
    await Promise.all(entries.filter(entry => entry.status === 'pending').map(async entry => {
      const startedAt = now()
      const blocked = !entry.scene && movementBlock(entry.entityId,entry.target,startedAt)
      if (blocked) {
        entry.status = 'error'
        entry.error = blocked
        return
      }
      entry.sentAt = new Date(startedAt).toISOString()
      try {
        const response = await ha.call('call_service', {
          domain:entry.scene ? 'input_boolean' : 'cover',
          service:entry.scene ? 'turn_' + entry.scene : entry.service ?? 'set_cover_position',
          target:{entity_id:entry.entityId},
          ...(!entry.scene && !entry.service ? {service_data:{position:entry.position}} : {}),
        })
        entry.status = 'accepted'
        if (!entry.scene) {
          const context = response?.context
          if (context?.id) entry.context = {id:context.id, user_id:context.user_id}
          if (entry.trigger === 'manual') {
            data.manualMoves[entry.entityId] = startedAt
          } else if (entry.trigger === 'scene-change' && data.manualMoves[entry.entityId] <= startedAt) {
            delete data.manualMoves[entry.entityId]
          }
        }
        log('info','control',entry.entityId + ' → ' + (entry.scene ?? entry.position))
      } catch (error) {
        entry.status = /timeout|connection closed/.test(error.message) ? 'unknown' : 'error'
        entry.error = error.message
        log('error','control',entry.entityId + ': ' + error.message)
      }
      entry.finishedAt = new Date(now()).toISOString()
    }))
    if (entries.length) save()
    scheduleManualExpiry()
  }

  function scheduleManualExpiry() {
    clearTimeout(manualExpiryTimer)
    if (!connected || !isArmed() || states.get(config?.entities.dayNightScene)?.state !== 'off') return
    const timestamp = now()
    const next = Math.min(...Object.values(data.manualMoves).map(at => at + MANUAL_LOCK_MS).filter(at => at > timestamp))
    if (!Number.isFinite(next)) return
    manualExpiryTimer = setTimeout(() => {
      enqueue(() => run('schedule'))
      scheduleManualExpiry()
    },next - timestamp)
    manualExpiryTimer.unref()
  }

  function trackMovement(id,movement) {
    const blind = blinds.get(id)
    if (!blind || now() - movement.at >= MANUAL_LOCK_MS || isCommandMovement(movement,blind,data.history)) return
    const previous = data.manualMoves[id]
    if (previous !== undefined && previous >= movement.at) return
    data.manualMoves[id] = movement.at
    if (previous === undefined || movement.at - previous >= MANUAL_LOCK_MS) {
      log('info','control',`External movement of ${id}. Manual lock until ${new Date(movement.at + MANUAL_LOCK_MS).toISOString()}.`)
    }
    save()
    scheduleManualExpiry()
  }

  const disconnect = ha.connect({
    snapshot(snapshot, zone, haConfig) {
      const {latitude,longitude} = haConfig ?? {}
      location = Number.isFinite(latitude) && Number.isFinite(longitude) ? {latitude,longitude} : null
      clock = new Intl.DateTimeFormat('en-GB', {timeZone:zone, hour:'2-digit', minute:'2-digit', hourCycle:'h23'})
      timeZone = clock.resolvedOptions().timeZone
      states = new Map(snapshot.map(state => [state.entity_id,state]))
      connected = true
      conditions.sample()
      connectionError = null
      scheduleManualExpiry()
      enqueue(async () => {
        log('info','app','Connected to Home Assistant')
        save()
        if (isArmed() && (data.scenePlan || nightEpochFor(states.get(config?.entities.dayNightScene)) ||
            hasImmediateRules())) await run('schedule')
      })
    },
    connection(active, reason) {
      connected = active
      connectionError = reason
      scheduleManualExpiry()
      scheduleSceneGroup()
      enqueue(() => { log('warning','app',reason); save() })
    },
    event(event) {
      const {entity_id:id, old_state:old, new_state:state} = event.data ?? {}
      if (!id) return
      const previous = states.get(id)
      if (state?.last_updated && previous?.last_updated &&
          Date.parse(state.last_updated) < Date.parse(previous.last_updated)) return
      if (state) states.set(id,state)
      else states.delete(id)
      if (blinds.has(id)) {
        const movement = coverMovement(previous,state,event,now())
        const changed = movement || previous?.state !== state?.state ||
          previous?.attributes?.current_position !== state?.attributes?.current_position
        if (changed) enqueue(async () => {
          if (movement) trackMovement(id,movement)
          if (isArmed() && (nightEpochFor(states.get(config?.entities.dayNightScene)) ||
              contactFor(id,now())?.open || windFor(id)?.reason === 'windRetractActive')) await run('schedule')
        })
      }
      if (state?.state !== previous?.state && config?.zones.some(zone => presenceSensors(zone).includes(id) || zone.indoorTemperature === id ||
          zone.contactSensors?.includes(id) || zone.blinds.some(blind => blind.contactSensors?.includes(id)))) {
        enqueue(() => run('schedule'))
      }
      if (config && (id === config.entities.weather ||
          (config.zones.some(zone => zone.outdoor) && id === config.entities.windSpeed))) {
        const windChanged = state?.state !== previous?.state ||
          ['cloud_coverage','wind_speed','wind_gust_speed','wind_speed_unit','unit_of_measurement']
            .some(key => state?.attributes?.[key] !== previous?.attributes?.[key])
        if (windChanged) enqueue(() => run('schedule'))
      }
      if (id === config?.entities.enabledStatus && state?.state !== previous?.state) {
        enqueue(async () => {
          if (id !== config?.entities.enabledStatus) return
          scheduleManualExpiry()
          scheduleSceneGroup()
          await run('schedule')
        })
      }
      if (id === config?.entities.dayNightScene) scheduleManualExpiry()
      if (id === config?.entities.dayNightScene && sceneState(old?.state) &&
          sceneState(state?.state) && old.state !== state.state && previous?.state !== state.state) {
        const eventConfig = config
        enqueue(() => {
          if (config === eventConfig && states.get(id)?.state === state.state) {
            return run('scene-change', state.state === 'on' ? 'day' : 'night')
          }
        })
      }
    },
  })

  let lastMinute
  function schedule() {
    timer = setTimeout(() => {
      const minute = Math.floor(now() / 60000)
      if (minute !== lastMinute) {
        lastMinute = minute
        enqueue(() => {
          conditions.sample()
          pruneRecords()
          if (recordsDirty) save()
          return run('schedule')
        })
      }
      schedule()
    }, 60000 - now() % 60000)
    timer.unref()
  }
  schedule()

  function commitConfiguration(next,pause) {
    config = next
    conditions.sample()
    data.config = exportConfig(next)
    configRevision = revision(data.config)
    const zoneIds = new Set(next.zones.map(zone => String(zone.id)))
    data.locks.zones = data.locks.zones.filter(entry => zoneIds.has(entry.id))
    if (pause) {
      data.armed = false
      data.scenePlan = null
      data.dayProgress = null
    }
    blinds = indexBlinds(next)
    data.manualMoves = Object.fromEntries(Object.entries(data.manualMoves).filter(([id]) => blinds.has(id)))
    data.summary = null
    scheduleSceneGroup()
    log('info','app',pause ? next.entities.enabledStatus ? 'Configuration imported. Control follows the Home Assistant switch.' :
      'Configuration imported. Control paused.' : 'Configuration saved.')
    save()
    scheduleManualExpiry()
  }

  function replaceConfiguration(value,{pause}) {
    const next = validateConfig(value)
    return enqueue(() => commitConfiguration(next,pause))
  }

  return {
    widgetView() {
      const sceneId = config?.entities.dayNightScene
      const enabledId = config?.entities.enabledStatus
      const sceneStateValue = states.get(sceneId)?.state
      let widgetConditions
      if (connected && config) {
        const {sunStatus,weather,temperature} = config.entities
        const sun = states.get(sunStatus)
        const sky = states.get(weather)
        const thermometer = states.get(temperature)
        const weatherReading = currentWeather(sky)
        const sunReading = sun && !['unknown','unavailable'].includes(sun.state) ? sun.attributes : undefined
        widgetConditions = {
          azimuth:Number.isFinite(sunReading?.azimuth) ? sunReading.azimuth : undefined,
          elevation:Number.isFinite(sunReading?.elevation) ? sunReading.elevation : undefined,
          ...weatherReading,
          temperature:asCelsius(thermometer?.state,thermometer?.attributes?.unit_of_measurement) ??
            (weatherReading.condition ? asCelsius(sky.attributes?.temperature,sky.attributes?.temperature_unit) : undefined),
        }
      }
      const zones = config?.zones.map((zone,index) => {
        const summary = data.summary?.zones?.[index]
        return {
          id:String(zone.id), name:zone.name, enabled:zone.enabled !== false, manualPreset:zone.manualPreset,
          lock:zoneLock(zone) ?? {}, shade:summary?.shade, reason:summary?.reason ?? summary?.sunInWindow,
          blinds:zone.blinds.map(blind => {
            const state = states.get(blind.entityId)
            const position = state?.attributes?.current_position
            const decision = summary?.blinds?.find(item => item.entityId === blind.entityId)
            return {
              name:blind.name, entityId:blind.entityId, positionInversed:Boolean(blind.positionInversed),
              appearance:blind.appearance, movement:blind.movement, hasDayNightStripes:blind.hasDayNightStripes,
              state:state?.state ?? 'unavailable', supportedFeatures:state?.attributes?.supported_features,
              position:Number.isFinite(position) ? fromDevicePosition(blind,position) : undefined,
              target:decision?.target, status:decision?.status, reason:decision?.reason,
            }
          }),
        }
      }) ?? []
      return {
        connected, armed:isArmed(), widgetsAdminOnly:config?.settings.widgetsAdminOnly === true, clockAt:now(), timeZone, global:data.locks.global,
        enabledId, automationSwitchAvailable:automationSwitchAvailable(),
        helperEnabled:!enabledId || states.get(enabledId)?.state === 'on',
        scene:sceneState(sceneStateValue) ? sceneStateValue === 'on' ? 'day' : 'night' : null,
        sceneId, latest:data.summary?.at, result:data.summary?.result,
        blockedTransition:data.summary?.blockedTransition, conditions:widgetConditions, zones,
      }
    },
    entityCatalog() {
      if (!connected) return []
      return Array.from(states,([id,entity]) => {
        if (!PICKER_ENTITY_DOMAINS.has(id.split('.')[0])) return
        const {friendly_name,unit_of_measurement,device_class,current_position} = entity.attributes ?? {}
        return {id,name:typeof friendly_name === 'string' && friendly_name.trim() ? friendly_name : id,
          state:typeof entity.state === 'string' ? entity.state : undefined,
          unit:typeof unit_of_measurement === 'string' ? unit_of_measurement : undefined,
          deviceClass:typeof device_class === 'string' ? device_class : undefined,
          position:id.startsWith('cover.') && Number.isFinite(current_position) ? current_position : undefined}
      }).filter(Boolean)
    },
    simulate,
    conditions() { return conditions.snapshot() },
    configuration() { return {config:data.config, configRevision} },
    status({includeConfig = true} = {}) {
      pruneRecords()
      const inputs = config ? Object.fromEntries(Object.keys(config.entitiesIndex).map(id => [id, states.get(id) ?? null])) : {}
      const positions = config?.zones.flatMap(zone => zone.blinds.map(blind => {
        const value = states.get(blind.entityId)?.attributes?.current_position
        return {entityId:blind.entityId, position:Number.isFinite(value) ? fromDevicePosition(blind,value) : undefined}
      })) ?? []
      return {
        connected, connectionError, storageError, timeZone, armed:isArmed(), automationSwitchAvailable:automationSwitchAvailable(),
        locks:data.locks, clockAt:now(),
        contactProtections:config ? configuredBlinds().flatMap(({zone,blind}) => {
          const protection = contactProtection(zone,blind,states,now())
          return protection ? [{zoneId:String(zone.id),entityId:blind.entityId,...protection}] : []
        }) : [],
        windProtections:(config?.zones ?? []).flatMap(zone => {
          const protection = outdoorProtection(zone,windReading())
          return protection ? [{zoneId:String(zone.id),...protection}] : []
        }),
        roomConditions:Array.from(roomPolicies(config,connected ? states : new Map(),conditions.measured(),now()),([zoneId,policy]) => ({zoneId,...policy})),
        shadingHolds:config ? Array.from(shadeHolds(now(),states.get(config.entities.dayNightScene)),
          ([zoneId,{until}]) => ({zoneId,until})) : [],
        sceneQueue:data.scenePlan ? {scene:data.scenePlan.scene,
          remaining:data.scenePlan.groups.reduce((count,group) => count+group.length,0),
          nextAt:new Date(Math.max(data.scenePlan.startedAt,data.sceneBusyUntil)).toISOString()} : undefined,
        ...(includeConfig ? {config:data.config} : {}), configRevision, location, inputs, positions, summary:data.summary,
        runs:includeConfig ? data.runs : data.runs.map(({at,trigger,scene,result}) => ({at,trigger,scene,result})),
        history:data.history, logs:data.logs,
        nextEvaluation:new Date((Math.floor(now() / 60000) + 1) * 60000).toISOString(),
      }
    },
    import(value) { return replaceConfiguration(value,{pause:true}) },
    saveConfiguration(value) { return replaceConfiguration(value,{pause:false}) },
    saveSettings(value) {
      return enqueue(() => {
        if (!config) throw new Error('Import a configuration first.')
        const next = validateConfig({settings:value?.settings,entities:value?.entities,zones:config.zones})
        commitConfiguration(next,false)
      })
    },
    saveZone(value) {
      return enqueue(() => {
        if (!config || !value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid zone.')
        const next = exportConfig(config)
        const zones = [...next.zones]
        if (value.id === undefined) {
          const used = new Set(zones.map(zone => String(zone.id)))
          let id = 1
          while (used.has(String(id))) id++
          zones.push({...value,id})
        } else {
          const index = zones.findIndex(zone => String(zone.id) === String(value.id))
          if (index < 0) throw new Error('Unknown zone.')
          zones[index] = {...value,id:zones[index].id}
        }
        commitConfiguration(validateConfig({...next,zones}),false)
      })
    },
    arm(value) {
      if (typeof value !== 'boolean') throw new Error('Expected a boolean armed value.')
      return enqueue(async () => {
        if (value && !config) throw new Error('Import a configuration first.')
        const id = config?.entities.enabledStatus
        if (id) {
          const state = states.get(id)?.state
          if (!automationSwitchAvailable()) throw new Error('Home Assistant automation switch is unavailable.')
          if ((state === 'on') !== value) {
            await ha.call('call_service',{domain:'input_boolean',service:value ? 'turn_on' : 'turn_off',target:{entity_id:id}})
          }
          return
        }
        data.armed = value
        log('info','app',value ? 'Control enabled' : 'Control paused')
        save()
        scheduleManualExpiry()
        scheduleSceneGroup()
        if (value && (data.scenePlan || nightEpochFor(states.get(config?.entities.dayNightScene)) ||
            hasImmediateRules())) return run('schedule')
      })
    },
    resumeNightBlind({zoneId,entityId} = {}) {
      return enqueue(async () => {
        if (!connected) throw new Error('Home Assistant is disconnected.')
        const nightEpoch = nightEpochFor(states.get(config?.entities.dayNightScene))
        if (nightEpoch === undefined) throw new Error('The night scene is not active.')
        const zone = typeof zoneId === 'string' && config?.zones.find(zone => String(zone.id) === zoneId)
        const blind = zone?.blinds.find(blind => blind.entityId === entityId)
        if (!blind) throw new Error('Unknown blind in zone.')
        const timestamp = now()
        if (!(data.manualMoves[entityId] + MANUAL_LOCK_MS > timestamp)) throw new Error('The manual lock has already ended.')
        const entry = directMovement(blind,100,{
          at:new Date(timestamp).toISOString(),trigger:'night-resume',reason:'Resume and close',nightEpoch,
        })
        record('history',entry)
        save()
        await sendEntries([entry])
        if (entry.status !== 'accepted') throw new Error(entry.error)
        delete data.manualMoves[entityId]
        log('info','control','Manual lock cleared: ' + entityId)
        save()
        scheduleManualExpiry()
        await run('schedule',undefined,true)
        return {ok:true}
      })
    },
    moveZone({zoneId,action,entityId} = {}) {
      return enqueue(async () => {
        if (!connected) throw new Error('Home Assistant is disconnected.')
        const zone = typeof zoneId === 'string' && config?.zones.find(zone => String(zone.id) === zoneId)
        if (!zone) throw new Error('Unknown zone.')
        const target = action === 'open' ? 0 : action === 'close' ? 100 :
          action === 'preset' ? zone.manualPreset?.closedness : undefined
        if (target === undefined) throw new Error('Unknown zone movement or missing position preset.')
        const at = new Date(now()).toISOString()
        const selected = entityId === undefined ? zone.blinds : zone.blinds.filter(blind => blind.entityId === entityId)
        if (!selected.length) throw new Error('Unknown blind in zone.')
        const entries = selected.map(blind => directMovement(blind,target,{
          at,trigger:'manual',reason:action === 'preset' ? zone.manualPreset.name : action === 'open' ? 'Open zone' : 'Close zone',
        }))
        for (const entry of entries) record('history',entry)
        save()
        await sendEntries(entries)
        const blocked = entries.filter(entry => entry.error === 'contactBlocked').length
        const windBlocked = entries.filter(entry => entry.error === 'windBlocked').length
        return {accepted:entries.filter(entry => entry.status === 'accepted').length,total:entries.length,
          ...(blocked ? {blocked} : {}),...(windBlocked ? {windBlocked} : {})}
      })
    },
    changeLock(value) {
      const change = readLockChange(value)
      return enqueue(() => {
        let scope = data.locks.global
        let label = 'Global'
        if (change.zoneId !== null) {
          const zone = config?.zones.find(zone => String(zone.id) === change.zoneId)
          if (!zone) throw new Error('Unknown zone.')
          scope = zoneLock(zone)
          if (!scope) {
            scope = {}
            data.locks.zones.push({id:change.zoneId,scope})
          }
          label = 'Zone ' + zone.name
        }
        let message
        if (lockFeatures.has(change.feature) && typeof change.enabled === 'boolean') {
          scope[change.feature] = change.enabled
          message = change.feature + (change.enabled ? ' enabled' : ' disabled')
        } else if (change.hours === 0) {
          delete scope.pause
          message = 'timed pause ended'
        } else {
          const startedAt = now()
          const until = startedAt + change.hours * 3_600_000
          scope.pause = {reason:change.reason,startedAt,until}
          message = 'paused for ' + change.reason + ' until ' + new Date(until).toISOString()
        }
        log('info','locks',label + ' · ' + message)
        save()
        if (isArmed() && nightEpochFor(states.get(config?.entities.dayNightScene))) return run('schedule')
      })
    },
    evaluate() {
      return enqueue(() => run('schedule'))
    },
    async stop() {
      stopped = true
      clearTimeout(sceneTimer)
      clearTimeout(timer)
      clearTimeout(manualExpiryTimer)
      disconnect()
      await queue
    },
  }
}
