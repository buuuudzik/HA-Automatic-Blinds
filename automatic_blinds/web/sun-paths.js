import {normalizeAzimuth} from './solar-grid.js'

export const PATH_COLORS = {minPath:'#52c8ff',maxPath:'#ed84ff',todayPath:'#88ff91'}

const DAY = 86_400_000
const RAD = Math.PI / 180
const {sin, cos, tan, asin, atan2} = Math

// Solar position equations from the original ABM implementation.
export function sunPosition(latitude, longitude, time) {
  const days = time / DAY - 10_957.5
  const anomaly = RAD * (357.5291 + 0.98560028 * days)
  const center = RAD * (1.9148 * sin(anomaly) + 0.02 * sin(2 * anomaly) + 0.0003 * sin(3 * anomaly))
  const ecliptic = anomaly + center + RAD * 102.9372 + Math.PI
  const tilt = RAD * 23.4397
  const declination = asin(sin(tilt) * sin(ecliptic))
  const ascension = atan2(sin(ecliptic) * cos(tilt), cos(ecliptic))
  const hourAngle = RAD * (280.16 + 360.9856235 * days + longitude) - ascension
  const phi = latitude * RAD
  return {
    azimuth: normalizeAzimuth(180 + atan2(sin(hourAngle), cos(hourAngle) * sin(phi) - tan(declination) * cos(phi)) / RAD),
    elevation: asin(sin(phi) * sin(declination) + cos(phi) * cos(declination) * cos(hourAngle)) / RAD,
    noonElevation: 90 - Math.abs(latitude - declination / RAD),
  }
}

export function calculateSunPaths({latitude,longitude}, timeZone, now = Date.now()) {
  const format = new Intl.DateTimeFormat('en-CA', {timeZone, year:'numeric', month:'2-digit', day:'2-digit'})
  const dayKey = time => {
    const parts = Object.fromEntries(format.formatToParts(time).map(({type,value}) => [type,value]))
    return parts.year + '-' + parts.month + '-' + parts.day
  }
  const date = dayKey(now)
  const year = Number(date.slice(0,4))
  const localDate = Date.parse(date + 'T00:00:00Z')
  let min
  let max
  for (let day = Date.UTC(year,0,1); day < Date.UTC(year + 1,0,1); day += DAY) {
    const time = day + (12 - longitude / 15) * 3_600_000
    const {noonElevation} = sunPosition(latitude,longitude,time)
    if (!min || noonElevation < min.elevation) min = {time,elevation:noonElevation}
    if (!max || noonElevation > max.elevation) max = {time,elevation:noonElevation}
  }

  function sample(anchor,targetDate) {
    const points = []
    for (let time = anchor - DAY; time <= anchor + DAY * 2; time += 5 * 60_000) {
      if (dayKey(time) !== targetDate) continue
      points.push({...sunPosition(latitude,longitude,time),time})
    }
    return points
  }

  return [
    {key:'minPath', date:dayKey(min.time), points:sample(min.time,dayKey(min.time))},
    {key:'maxPath', date:dayKey(max.time), points:sample(max.time,dayKey(max.time))},
    {key:'todayPath', date, points:sample(localDate,date)},
  ]
}

const noPaths = []
let cachedPaths
let cachedPathsKey
export function pathsFor(environment) {
  if (!environment.location) return noPaths
  const {location,timeZone} = environment
  const day = new Intl.DateTimeFormat('en-CA',{timeZone,dateStyle:'short'}).format(Date.now())
  const key = JSON.stringify([location,timeZone,day])
  if (key !== cachedPathsKey) {
    cachedPathsKey = key
    cachedPaths = calculateSunPaths(location,timeZone)
  }
  return cachedPaths
}
