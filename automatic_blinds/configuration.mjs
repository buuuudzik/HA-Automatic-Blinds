const entityDomains = {
  enabledStatus: 'input_boolean', sunStatus: 'sun', temperature: 'sensor',
  dayNightScene: 'input_boolean', daySceneHour: 'input_datetime',
  nightSceneHour: 'input_datetime', weather: 'weather',
}
const required = new Set(['sunStatus', 'dayNightScene', 'daySceneHour', 'nightSceneHour'])
const flags = ['logging', 'notBeforeSun', 'notAfterSun', 'sunCorrectionOnlyAtQuarterHours']
const angles = ['azimuthDirection', 'azimuthMinOffset', 'azimuthMaxOffset', 'elevationMin', 'elevationMax']
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const name = value => typeof value === 'string' && value.trim().length > 0
const entity = (value, domain) => typeof value === 'string' && new RegExp('^' + domain + '\\.[a-z0-9_]+$').test(value)
const optionalFlags = (value, keys) => keys.every(key => value[key] === undefined || typeof value[key] === 'boolean')

export function validateConfig(config) {
  if (!object(config) || !object(config.entities) || !object(config.settings) || !Array.isArray(config.zones) || !config.zones.length) {
    throw new Error('Configuration requires settings, entities and at least one zone.')
  }
  const {entities, settings, zones} = config
  const used = new Set()
  for (const [key, domain] of Object.entries(entityDomains)) {
    const id = entities[key]
    if (id === undefined && !required.has(key)) continue
    if (!entity(id, domain) || used.has(id)) throw new Error('Invalid or duplicate entity: ' + key)
    used.add(id)
  }
  if (!optionalFlags(settings, flags) || (settings.minTemp !== undefined && !Number.isFinite(settings.minTemp))) {
    throw new Error('Invalid automation settings.')
  }
  const zoneIds = new Set()
  for (const [index, zone] of zones.entries()) {
    if (!object(zone) || !name(zone.name) || !(name(zone.id) || Number.isFinite(zone.id)) ||
        zoneIds.has(String(zone.id)) || !optionalFlags(zone, ['enabled', 'isBedroom', 'logging']) ||
        !Array.isArray(zone.blinds) || !zone.blinds.length) {
      throw new Error('Invalid zone #' + (index + 1))
    }
    zoneIds.add(String(zone.id))
    const sun = zone.sunConfig
    if (sun !== undefined && (!object(sun) || !angles.every(key => Number.isFinite(sun[key])) ||
        sun.azimuthMinOffset > sun.azimuthMaxOffset || sun.elevationMin > sun.elevationMax)) {
      throw new Error('Invalid solar range: ' + zone.name)
    }
    for (const blind of zone.blinds) {
      if (!object(blind) || !name(blind.name) || !entity(blind.entityId, 'cover') || used.has(blind.entityId) ||
          !optionalFlags(blind, ['positionInversed', 'hasDayNightStripes'])) {
        throw new Error('Invalid or duplicate blind in zone: ' + zone.name)
      }
      used.add(blind.entityId)
    }
  }
  return {
    settings, entities, zones,
    entitiesIndex: Object.fromEntries([...used].map(id => [id, true])),
  }
}

export function exportConfig(config) {
  if (!config) return null
  const {settings, entities, zones} = config
  return {settings, entities, zones}
}
