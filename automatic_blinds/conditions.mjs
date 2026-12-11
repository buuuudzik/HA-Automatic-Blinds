const MINUTE = 60_000
const HOURS = 6
const WET = new Set(['rainy','pouring','lightning','lightning-rainy','snowy','snowy-rainy','hail'])
const VARIABLE = new Set(['partlycloudy','windy-variant'])

function numeric(value) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return undefined
  const number = Number(value)
  return Number.isFinite(number) ? number : undefined
}

export function asCelsius(value,unit) {
  const temperature = numeric(value)
  if (temperature === undefined) return
  if (['°F','F'].includes(unit)) return (temperature - 32) * 5 / 9
  if (unit === 'K') return temperature - 273.15
  if (unit === undefined || unit === '' || ['°C','C'].includes(unit)) return temperature
}

function percentage(value) {
  const number = numeric(value)
  return number >= 0 && number <= 100 ? number : undefined
}

export function currentWeather(entity) {
  if (!entity || ['unknown','unavailable'].includes(entity.state)) return {}
  return {condition:entity.state,cloud:percentage(entity.attributes?.cloud_coverage)}
}

function illuminance(value,unit) {
  const number = numeric(value)
  if (!(number >= 0)) return
  if (unit === 'klx') return number * 1000
  if (unit === 'lx' || unit === undefined || unit === '') return number
}

const WIND_UNITS = new Map([['km/h',1],['m/s',3.6],['mph',1.609344],['kn',1.852],['kt',1.852],['ft/s',1.09728]])
const NO_WIND_READING = new Set(['unavailable','unknown'])

export function measuredWind(entities,states) {
  function speed(value,unit) {
    const number = numeric(value)
    const factor = WIND_UNITS.get(unit)
    return number >= 0 && factor !== undefined ? number * factor : undefined
  }

  const sensor = states.get(entities.windSpeed)
  const weather = states.get(entities.weather)
  const attributes = weather && !NO_WIND_READING.has(weather.state) ? weather.attributes : undefined
  const values = [
    speed(sensor?.state,sensor?.attributes?.unit_of_measurement),
    speed(attributes?.wind_speed,attributes?.wind_speed_unit),
    speed(attributes?.wind_gust_speed,attributes?.wind_speed_unit),
  ].filter(value => value !== undefined)
  return values.length ? Math.max(...values) : undefined
}

function dewPoint(temperature,humidity) {
  if (temperature === undefined || !(humidity > 0) || temperature <= -80 || temperature > 65) return
  const coefficient = Math.log(humidity / 100) + 17.62 * temperature / (243.12 + temperature)
  return 243.12 * coefficient / (17.62 - coefficient)
}

export function lightAssessment(samples,threshold,at) {
  const recent = samples.filter(sample => sample.at >= at - 15*MINUTE)
  const latest = recent.at(-1)
  if (latest?.lux === undefined || at - latest.at >= 2*MINUTE) return {state:'missing',switches:0}
  let previous, switches = 0
  for (const {lux} of recent) {
    if (lux === undefined) {previous = undefined; continue}
    const level = lux <= threshold * .8 ? 'dim' : lux >= threshold * 1.2 ? 'bright' : undefined
    if (!level) continue
    if (previous && level !== previous) switches++
    previous = level
  }
  if (switches >= 2) return {state:'variable',switches}
  const last = recent.slice(-3)
  const continuous = last.length === 3 && last[2].at - last[0].at <= 3*MINUTE
  if (continuous && last.every(({lux}) => lux >= threshold)) return {state:'bright',switches}
  if (continuous && last.every(({lux}) => lux < threshold)) return {state:'dim',switches}
  return {state:'settling',switches}
}

export function forecastOutlook(rows,at) {
  const next = rows.filter(row => row.at >= at - MINUTE && row.at <= at + HOURS*60*MINUTE)
  return next.map((row,index) => {
    const previousCloud = next[index - 1]?.cloud
    const rain = WET.has(row.condition) || row.rainChance >= 50 || row.precipitation > 0
    const variable = VARIABLE.has(row.condition) || (row.cloud >= 25 && row.cloud <= 75) ||
      Math.abs(previousCloud - row.cloud) >= 30
    return {...row,risk:rain ? 'wet' : variable ? 'variable' :
      row.cloud !== undefined || row.condition ? 'steady' : 'missing'}
  })
}

export function createConditionsMonitor({ha,now,config,states,connected}) {
  let sensorKey, samples = [], cache

  function sync() {
    const entities = config()?.entities ?? {}
    const key = JSON.stringify([entities.temperature,entities.humidity,entities.porchIlluminance])
    if (key !== sensorKey) {
      sensorKey = key
      samples = []
    }
    return entities
  }

  function readings(entities) {
    const read = key => connected() ? states().get(entities[key]) : undefined
    const outside = read('temperature')
    const humidity = read('humidity')
    const porch = read('porchIlluminance')
    return {
      temperature:asCelsius(outside?.state,outside?.attributes?.unit_of_measurement),
      humidity:percentage(humidity?.state),
      lux:illuminance(porch?.state,porch?.attributes?.unit_of_measurement),
    }
  }

  function sample() {
    const entities = sync()
    if (!config()) return
    const at = Math.floor(now() / MINUTE) * MINUTE
    samples = samples.filter(item => item.at >= at - HOURS*60*MINUTE && item.at < at)
    samples.push({at,...readings(entities)})
  }

  function measured() {
    const entities = sync()
    const live = readings(entities)
    const threshold = config()?.settings?.porchLuxThreshold ?? 10_000
    const at = Math.floor(now() / MINUTE) * MINUTE
    const points = [...samples.filter(item => item.at < at && item.at >= at - HOURS*60*MINUTE),{at,...live}]
    const dew = dewPoint(live.temperature,live.humidity)
    const thermal = live.temperature === undefined ? 'missing' : live.temperature < 10 ? 'cold' :
      live.temperature >= 24 ? dew >= 17 ? 'warmHumid' : 'warm' : 'mild'
    return {...live,...currentWeather(connected() ? states().get(entities.weather) : undefined),wind:connected() ? measuredWind(entities,states()) : undefined,dewPoint:dew,thermal,threshold,
      light:lightAssessment(points,threshold,now()),points}
  }

  async function snapshot() {
    const entities = sync()
    const id = entities.weather
    if (cache?.id !== id) cache = {id,nextAt:0}
    cache ??= {id,nextAt:0}
    const result = cache
    if (id && connected() && now() >= result.nextAt && !result.pending) {
      const unit = states().get(id)?.attributes?.temperature_unit
      result.pending = (async () => {
        try {
          const payload = await ha.call('call_service',{domain:'weather',service:'get_forecasts',
            target:{entity_id:id},service_data:{type:'hourly'},return_response:true})
          const forecast = payload?.response?.[id]?.forecast
          if (!Array.isArray(forecast)) throw new Error('No hourly forecast')
          result.rows = forecast.flatMap(row => {
            const at = Date.parse(row?.datetime)
            if (!Number.isFinite(at)) return []
            return [{at,temperature:asCelsius(row.temperature,unit),humidity:percentage(row.humidity),
              cloud:percentage(row.cloud_coverage),rainChance:percentage(row.precipitation_probability),
              precipitation:numeric(row.precipitation),condition:typeof row.condition === 'string' ? row.condition : undefined}]
          }).sort((a,b) => a.at-b.at)
          result.updatedAt = now()
          result.nextAt = now() + 15*MINUTE
          result.failed = false
        } catch {
          result.failed = true
          result.nextAt = now() + 2*MINUTE
        }
      })().finally(() => {result.pending = undefined})
    }
    const fresh = now() - result.updatedAt < 90*MINUTE
    const forecast = fresh ? forecastOutlook(result.rows,now()) : []
    return {entities,connected:connected(),...measured(),forecast,forecastAt:result.updatedAt,
      forecastState:!id ? 'missing' : result.pending && !forecast.length ? 'loading' :
        (result.failed || !connected()) && forecast.length ? 'stale' : forecast.length ? 'ready' : 'unavailable'}
  }

  return {sample,measured,snapshot}
}
