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

export function roomPolicies(config,states,weather) {
  return new Map((config?.zones ?? []).flatMap(zone => {
    if (!zone.presenceSensor && !zone.indoorTemperature) return []
    const rawPresence = states.get(zone.presenceSensor)?.state
    const locationTracker = /^(person|device_tracker)\./.test(zone.presenceSensor ?? '')
    const presence = locationTracker && rawPresence && !['unknown','unavailable'].includes(rawPresence) ?
      rawPresence === 'home' ? 'on' : 'off' : rawPresence
    const indoor = states.get(zone.indoorTemperature)
    const temperature = asCelsius(indoor?.state,indoor?.attributes?.unit_of_measurement)
    const action = presence === 'on' ? zone.whenPresent : presence === 'off' ? zone.whenAbsent : undefined
    const base = {presence,temperature,action}
    const elevation = states.get(config.entities.sunStatus)?.attributes?.elevation
    const hasAction = [zone.whenPresent,zone.whenAbsent].some(value => value && value !== 'auto')
    const policy = (() => {
      if (!['on','off'].includes(presence)) return hasAction ? {hold:true,reason:'presenceUnknown'} : {}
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
