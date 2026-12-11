import {validSceneSchedule} from "./web/scene-schedule.js"
import {presetIcons} from './web/zone-preset.js'
import {appearances, movements} from './web/blind-visual.js'
import {CELLS, MAX_IMAGE_LENGTH, shadeLevels} from './web/solar-grid.js'

const entityDomains = {
  enabledStatus: 'input_boolean', sunStatus: 'sun', temperature: 'sensor',
  dayNightScene: 'input_boolean', daySceneHour: 'input_datetime',
  nightSceneHour: 'input_datetime', weather: 'weather', humidity: 'sensor', porchIlluminance: 'sensor', windSpeed: 'sensor',
}
const flags = ['widgetsAdminOnly', 'logging', 'notBeforeSun', 'notAfterSun', 'sunCorrectionOnlyAtQuarterHours', 'shadeDirectlyOnDay', 'usePorchForShading']
const angles = ['azimuthDirection', 'azimuthMinOffset', 'azimuthMaxOffset', 'elevationMin', 'elevationMax']
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const name = value => typeof value === 'string' && value.trim().length > 0
const entity = (value, domain) => typeof value === 'string' && new RegExp('^' + domain + '\\.[a-z0-9_]+$').test(value)
const optionalFlags = (value, keys) => keys.every(key => value[key] === undefined || typeof value[key] === 'boolean')

const maskPattern = new RegExp('^[0-3]{' + CELLS + '}$')
const within = (value,min,max) => Number.isFinite(value) && value >= min && value <= max
const optionalInteger = (value,min,max) => value === undefined || (Number.isInteger(value) && within(value,min,max))

const roomActions = new Set(['auto','hold','open','close','winter'])
const presenceDomains = ['binary_sensor','input_boolean','person','device_tracker']
const validPresenceSensors = ids => ids === undefined || (Array.isArray(ids) && ids.length <= 24 &&
  new Set(ids).size === ids.length && ids.every(id => presenceDomains.some(domain => entity(id,domain))))
const validContactSensors = ids => ids === undefined || (Array.isArray(ids) && ids.length <= 24 &&
  new Set(ids).size === ids.length && ids.every(id => entity(id,'binary_sensor')))
const optionalTemperature = value => value === undefined || within(value,-50,60)

function validWindow(window) {
  return object(window) && name(window.name) && typeof window.mask === 'string' && window.mask.length === CELLS && maskPattern.test(window.mask) &&
    within(window.rotation,0,360) && object(window.crop) &&
    within(window.crop.x,0,1) && within(window.crop.y,0,1) && within(window.crop.zoom,1,6) &&
    ['circle','panorama'].includes(window.projection) &&
    (window.image === undefined || (typeof window.image === 'string' && window.image.length <= MAX_IMAGE_LENGTH &&
      /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(window.image)))
}

export function validateConfig(config) {
  if (!object(config) || !object(config.entities) || !object(config.settings) || !Array.isArray(config.zones) || !config.zones.length) {
    throw new Error('Configuration requires settings, entities and at least one zone.')
  }
  const {entities, settings, zones} = config
  const required = new Set(['sunStatus','dayNightScene'])
  for (const scene of ['day','night']) {
    if (settings[scene + 'SceneMode'] === undefined) required.add(scene + 'SceneHour')
    if (!validSceneSchedule(settings,scene)) throw new Error('Invalid ' + scene + ' scene schedule.')
  }
  for (const key of ['sceneSunElevation','nightSunElevation']) {
    if (settings[key] !== undefined && !within(settings[key],-90,90)) throw new Error('Invalid scene sun elevation.')
  }
  const used = new Set()
  for (const [key, domain] of Object.entries(entityDomains)) {
    const id = entities[key]
    if (id === undefined && !required.has(key)) continue
    if (!entity(id, domain) || used.has(id)) throw new Error('Invalid or duplicate entity: ' + key)
    used.add(id)
  }
  if (!optionalFlags(settings, flags) || (settings.minTemp !== undefined && !Number.isFinite(settings.minTemp)) ||
      (settings.sceneGrouping !== undefined && !['limited','bedroom','all'].includes(settings.sceneGrouping)) ||
      !optionalInteger(settings.porchLuxThreshold,1,200000) || !optionalInteger(settings.sceneMaxConcurrent,1,1000) || !optionalInteger(settings.shadeDelayMinutes,0,1440)) {
    throw new Error('Invalid automation settings.')
  }
  const zoneIds = new Set()
  for (const [index, zone] of zones.entries()) {
    if (!object(zone) || !name(zone.name) || !(name(zone.id) || Number.isFinite(zone.id)) ||
        zoneIds.has(String(zone.id)) || !optionalFlags(zone, ['enabled', 'isBedroom', 'logging', 'allowCloseAfterTwoHours', 'outdoor', 'veryLoud']) ||
        !Array.isArray(zone.blinds) || (zone.behaviour !== undefined && !['lazy','normal','fast'].includes(zone.behaviour)) ||
        !optionalInteger(zone.bedroomDistance,0,1000) ||
        !optionalInteger(zone.shadeDelayMinutes,0,1440) || !optionalInteger(zone.brightnessMin,0,200000) ||
        !optionalTemperature(zone.temperatureMin) || (zone.windMax !== undefined && !within(zone.windMax,1,300)) ||
        (zone.outdoor && zone.windMax === undefined) ||
        (zone.windRetract !== undefined && !['open','closed'].includes(zone.windRetract))) {
      throw new Error('Invalid zone #' + (index + 1))
    }
    if (zone.notes !== undefined && (typeof zone.notes !== 'string' || zone.notes.length > 2000)) {
      throw new Error('Invalid zone notes: ' + zone.name)
    }
    if (!validContactSensors(zone.contactSensors) ||
        (zone.presenceSensor !== undefined && !presenceDomains.some(domain => entity(zone.presenceSensor,domain))) ||
        !validPresenceSensors(zone.presenceSensors) || !validPresenceSensors(zone.invertedPresenceSensors) ||
        !optionalInteger(zone.presenceMinutes,0,1440) || !optionalInteger(zone.absenceMinutes,0,1440) ||
        !optionalInteger(zone.cloudMax,0,100) ||
        (zone.indoorTemperature !== undefined && !entity(zone.indoorTemperature,'sensor')) ||
        !optionalTemperature(zone.winterOutdoorMax) || !optionalTemperature(zone.winterIndoorTarget) ||
        [zone.whenPresent,zone.whenAbsent].some(action => action !== undefined && !roomActions.has(action))) {
      throw new Error('Invalid room or contact settings: ' + zone.name)
    }
    const [,low,medium,high] = shadeLevels(zone)
    if (![low,medium,high].every(value => Number.isInteger(value) && within(value,1,100)) ||
        low > medium || medium > high ||
        [zone.shadeLow,zone.shadeMedium,zone.shadeHigh].some(value => value === null)) {
      throw new Error('Invalid shading levels: ' + zone.name)
    }
    zoneIds.add(String(zone.id))
    const sun = zone.sunConfig
    if (sun !== undefined && (!object(sun) || !angles.every(key => Number.isFinite(sun[key])) ||
        sun.azimuthMinOffset > sun.azimuthMaxOffset || sun.elevationMin > sun.elevationMax)) {
      throw new Error('Invalid solar range: ' + zone.name)
    }
    const preset = zone.manualPreset
    if (preset !== undefined && (!object(preset) || !name(preset.name) || preset.name.length > 60 ||
        !Number.isInteger(preset.closedness) || !within(preset.closedness,1,99) ||
        (preset.icon !== undefined && !Object.hasOwn(presetIcons,preset.icon)))) {
      throw new Error('Invalid manual position preset in zone: ' + zone.name)
    }
    const map = zone.solarMap
    if (map !== undefined && (!object(map) || typeof map.enabled !== 'boolean' || !Array.isArray(map.windows) ||
        map.windows.length > 12 || !map.windows.every(validWindow) ||
        (map.enabled && !map.windows.some(window => /[1-3]/.test(window.mask))))) {
      throw new Error('Invalid solar map or empty active mask in zone: ' + zone.name)
    }
    for (const blind of zone.blinds) {
      if (!object(blind) || !name(blind.name) || !entity(blind.entityId, 'cover') || used.has(blind.entityId) ||
          !optionalFlags(blind, ['positionInversed', 'hasDayNightStripes', 'veryLoud', 'useShadeLevels']) ||
          !validContactSensors(blind.contactSensors) || !optionalInteger(blind.travelSeconds,1,3600) ||
          (blind.appearance !== undefined && !appearances.includes(blind.appearance)) ||
          (blind.movement !== undefined && !movements.includes(blind.movement))) {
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
