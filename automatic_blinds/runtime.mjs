import {createHash} from 'node:crypto'
import {mkdirSync, readFileSync, renameSync, writeFileSync} from 'node:fs'
import {dirname} from 'node:path'
import {AutomaticBlinds, MANUAL_LOCK_MS, SUMMARY_KEY, isSceneCommand, fromDevicePosition, toDevicePosition} from './core.mjs'
import {coverMovement, isCommandMovement} from './cover-movement.mjs'
import {exportConfig, validateConfig} from './configuration.mjs'

const LIMITS = {runs: 1440, history: 1000, logs: 1000}
const sceneState = state => state === 'on' || state === 'off'
const nightEpochFor = state => state?.state === 'off' ? state.last_changed ?? state.last_updated ?? 'off' : undefined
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
  const data = {config:null, armed:false, manualMoves:{}, summary:null, runs:[], history:[], logs:[], locks:{global:{},zones:[]}}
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
  let storageError = null
  let connectionError = null

  function save() {
    try {
      writeFileSync(file + '.tmp', JSON.stringify(data), {mode:0o600})
      renameSync(file + '.tmp', file)
      storageError = null
    } catch (error) {
      data.armed = false
      storageError = error.message
      throw error
    }
  }

  let recovered = false
  for (const entry of data.history) {
    if (entry.status !== 'pending') continue
    entry.status = 'unknown'
    recovered = true
  }
  if (recovered) save()

  function record(key, entry) {
    data[key].unshift(entry)
    data[key].length = Math.min(data[key].length, LIMITS[key])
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
    if (!data.armed || epoch === undefined) return new Set()
    const attempts = new Map()
    for (const entry of data.history) {
      if (entry.nightEpoch !== epoch || !['scene-change','scene-retry','night-recovery','night-manual-expiry','night-resume'].includes(entry.trigger) ||
          entry.status === 'preview') continue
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

  async function run(trigger, scene, summaryOnly = false) {
    if (!connected || !config) return
    const timestamp = now()
    const seenScene = states.get(config.entities.dayNightScene)
    if (!sceneState(seenScene?.state)) return
    const nightEpoch = nightEpochFor(seenScene)
    const nightCorrections = scene ? new Set() : nightCorrectionsFor(nightEpoch,timestamp)
    const values = new Map([[SUMMARY_KEY,data.summary]])
    const store = {get:key => values.get(key), set:(key,value) => values.set(key,value)}
    const locks = {global:data.locks.global,zones:config.zones.map(zoneLock)}
    const engine = new AutomaticBlinds(
      config, () => timestamp, store, states, clock,
      (source,message) => log('debug',source,message), locks, data.manualMoves, nightCorrections,
    )
    const commands = scene ? engine.onSceneChange(scene) : engine.onScheduleEvent()
    const summary = {...store.get(SUMMARY_KEY), armed:data.armed}
    data.summary = summary
    if (summaryOnly) {save();return}
    record('runs', summary)
    const entries = commands.map(command => {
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
      return {
        at:summary.at, trigger:source, entityId,
        nightEpoch:nightCommand ? nightEpoch : undefined,
        service:nativeClose ? 'close_cover' : nightCommand ? endpointService(entityId,100) : undefined,
        name:decision?.name, previous:decision?.position, target:decision?.target,
        position:scene ? undefined : payload.data.position,
        scene:scene ? payload.command : undefined,
        reason:scene ? summary.result : decision?.reason,
        status:data.armed ? 'pending' : 'preview',
      }
    })
    for (const entry of entries) record('history', entry)
    save()
    if (!data.armed) return
    await sendEntries(entries)
  }

  async function sendEntries(entries) {
    await Promise.all(entries.filter(entry => entry.status === 'pending').map(async entry => {
      const startedAt = now()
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
    if (!connected || !data.armed || states.get(config?.entities.dayNightScene)?.state !== 'off') return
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
      connectionError = null
      scheduleManualExpiry()
      enqueue(async () => {
        log('info','app','Connected to Home Assistant')
        save()
        if (data.armed && nightEpochFor(states.get(config?.entities.dayNightScene))) await run('schedule')
      })
    },
    connection(active, reason) {
      connected = active
      connectionError = reason
      scheduleManualExpiry()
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
          if (data.armed && nightEpochFor(states.get(config?.entities.dayNightScene))) await run('schedule')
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
        enqueue(() => run('schedule'))
      }
      schedule()
    }, 60000 - now() % 60000)
    timer.unref()
  }
  schedule()

  return {
    widgetView() {
      const sceneId = config?.entities.dayNightScene
      const enabledId = config?.entities.enabledStatus
      const sceneStateValue = states.get(sceneId)?.state
      const zones = config?.zones.map((zone,index) => {
        const summary = data.summary?.zones[index]
        return {
          id:String(zone.id), name:zone.name, enabled:zone.enabled !== false, manualPreset:zone.manualPreset,
          lock:zoneLock(zone) ?? {}, shade:summary?.shade, reason:summary?.reason ?? summary?.sunInWindow,
          blinds:zone.blinds.map(blind => {
            const state = states.get(blind.entityId)
            const position = state?.attributes?.current_position
            const decision = summary?.blinds.find(item => item.entityId === blind.entityId)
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
        connected, armed:data.armed, clockAt:now(), timeZone, global:data.locks.global,
        helperEnabled:!enabledId || states.get(enabledId)?.state === 'on',
        scene:sceneState(sceneStateValue) ? sceneStateValue === 'on' ? 'day' : 'night' : null,
        sceneId, latest:data.summary?.at, result:data.summary?.result,
        blockedTransition:data.summary?.blockedTransition, zones,
      }
    },
    configuration() { return {config:data.config, configRevision} },
    status({includeConfig = true} = {}) {
      const inputs = config ? Object.fromEntries(Object.keys(config.entitiesIndex).map(id => [id, states.get(id) ?? null])) : {}
      const positions = config?.zones.flatMap(zone => zone.blinds.map(blind => {
        const value = states.get(blind.entityId)?.attributes?.current_position
        return {entityId:blind.entityId, position:Number.isFinite(value) ? fromDevicePosition(blind,value) : undefined}
      })) ?? []
      return {
        connected, connectionError, storageError, timeZone, armed:data.armed,
        locks:data.locks, clockAt:now(),
        ...(includeConfig ? {config:data.config} : {}), configRevision, location, inputs, positions, summary:data.summary,
        runs:data.runs.slice(0,200), history:data.history, logs:data.logs,
        nextEvaluation:new Date((Math.floor(now() / 60000) + 1) * 60000).toISOString(),
      }
    },
    import(value) {
      const next = validateConfig(value)
      return enqueue(() => {
        config = next
        data.config = exportConfig(next)
        configRevision = revision(data.config)
        const zoneIds = new Set(next.zones.map(zone => String(zone.id)))
        data.locks.zones = data.locks.zones.filter(entry => zoneIds.has(entry.id))
        data.armed = false
        blinds = indexBlinds(next)
        data.manualMoves = Object.fromEntries(Object.entries(data.manualMoves).filter(([id]) => blinds.has(id)))
        data.summary = null
        log('info','app','Configuration imported. Control paused.')
        save()
        scheduleManualExpiry()
      })
    },
    arm(value) {
      if (typeof value !== 'boolean') throw new Error('Expected a boolean armed value.')
      return enqueue(() => {
        if (value && !config) throw new Error('Import a configuration first.')
        data.armed = value
        log('info','app',value ? 'Control enabled' : 'Control paused')
        save()
        scheduleManualExpiry()
        if (value && nightEpochFor(states.get(config?.entities.dayNightScene))) return run('schedule')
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
        return {accepted:entries.filter(entry => entry.status === 'accepted').length,total:entries.length}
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
        if (data.armed && nightEpochFor(states.get(config?.entities.dayNightScene))) return run('schedule')
      })
    },
    evaluate() {
      return enqueue(() => run('schedule'))
    },
    async stop() {
      clearTimeout(timer)
      clearTimeout(manualExpiryTimer)
      disconnect()
      await queue
    },
  }
}
