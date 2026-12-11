import {asCelsius} from './conditions.mjs'

const MINUTE = 60_000

export function contactProtection(zone,blind,states,at) {
  const ids = [...new Set([...(zone.contactSensors ?? []),...(blind.contactSensors ?? [])])]
  const contacts = ids.flatMap(id => {
    const entity = states.get(id)
    const changedAt = Date.parse(entity?.last_changed)
    if (entity?.state === 'on') {
      const until = zone.allowCloseAfterTwoHours && Number.isFinite(changedAt) && changedAt <= at ?
        changedAt + 120*MINUTE : undefined
      return until !== undefined && until <= at ? [] : [{id,reason:'contactOpen',until,open:true}]
    }
    if (entity?.state === 'off') {
      if (!Number.isFinite(changedAt) || changedAt > at) return [{id,reason:'contactUnknown',open:false}]
      const until = changedAt + 15*MINUTE
      return until > at ? [{id,reason:'contactCooldown',until,open:false}] : []
    }
    return [{id,reason:'contactUnknown',open:false}]
  })
  return contacts.find(contact => contact.reason === 'contactOpen') ??
    contacts.filter(contact => contact.reason === 'contactCooldown').sort((a,b) => b.until-a.until)[0] ??
    contacts.find(contact => contact.reason === 'contactUnknown')
}

export function presenceSensors(zone) {
  return zone.presenceSensors ?? (zone.presenceSensor ? [zone.presenceSensor] : [])
}

function roomPresence(zone,states,at) {
  const sensors = presenceSensors(zone).map(id => {
    const entity = states.get(id)
    let state = entity?.state
    if (/^(person|device_tracker)\./.test(id) && state && !['unknown','unavailable'].includes(state)) {
      state = state === 'home' ? 'on' : 'off'
    }
    if (zone.invertedPresenceSensors?.includes(id) && ['on','off'].includes(state)) {
      state = state === 'on' ? 'off' : 'on'
    }
    return {state,changedAt:Date.parse(entity?.last_changed)}
  })
  const active = sensors.filter(sensor => sensor.state === 'on')
  const absent = sensors.length > 0 && sensors.every(sensor => sensor.state === 'off')
  const presence = active.length ? 'on' : absent ? 'off' : undefined
  const minutes = presence === 'on' ? zone.presenceMinutes : zone.absenceMinutes
  if (!presence || !minutes) return {presence}
  const timestamps = (active.length ? active : sensors).map(sensor => sensor.changedAt)
    .filter(timestamp => timestamp <= at)
  if (!timestamps.length || (absent && timestamps.length !== sensors.length)) return {presence,pending:true}
  const until = (active.length ? Math.min(...timestamps) : Math.max(...timestamps)) + minutes*MINUTE
  return {presence,pending:until > at,until:until > at ? until : undefined}
}

export function roomPolicies(config,states,weather,at) {
  return new Map((config?.zones ?? []).flatMap(zone => {
    if (!presenceSensors(zone).length && !zone.indoorTemperature) return []
    const {presence,pending,until} = roomPresence(zone,states,at)
    const indoor = states.get(zone.indoorTemperature)
    const temperature = asCelsius(indoor?.state,indoor?.attributes?.unit_of_measurement)
    const action = presence === 'on' ? zone.whenPresent : presence === 'off' ? zone.whenAbsent : undefined
    const base = {presence,temperature,action,until}
    const elevation = states.get(config.entities.sunStatus)?.attributes?.elevation
    const hasAction = [zone.whenPresent,zone.whenAbsent].some(value => value && value !== 'auto')
    const policy = (() => {
      if (!['on','off'].includes(presence)) return hasAction ? {hold:true,reason:'presenceUnknown'} : {}
      if (pending) return hasAction ? {hold:true,reason:presence === 'on' ? 'presencePending' : 'absencePending'} : {}
      if (action === 'hold') return {hold:true,reason:'presenceHold'}
      if (action === 'open' || action === 'close') return {target:action === 'open' ? 0 : 100,reason:action === 'open' ? 'presenceOpen' : 'presenceClose'}
      if (action !== 'winter') return {}
      if (temperature === undefined || weather.temperature === undefined) return {hold:true,reason:'winterMissing'}
      if (weather.temperature > (zone.winterOutdoorMax ?? 10) || temperature >= (zone.winterIndoorTarget ?? 21)) return {}
      if (elevation <= 0) return {target:100,reason:'winterClouds'}
      if (elevation > 0 && weather.light.state === 'bright') return {target:0,reason:'winterSun'}
      if (weather.light.state === 'dim') return {target:100,reason:'winterClouds'}
      return {hold:true,reason:'winterWait'}
    })()
    return [[String(zone.id),{...base,...policy}]]
  }))
}


export function outdoorProtection(zone,wind) {
  if (!zone.outdoor || zone.windMax === undefined || (wind !== undefined && wind < zone.windMax)) return
  const target = zone.windRetract === 'closed' ? 100 : 0
  return {target,wind,limit:zone.windMax,reason:wind === undefined ? 'windUnavailable' : 'windRetractActive'}
}
