import {localSolarTime, solarTimestamp, sunPosition} from "./sun-paths.js"

export const sceneModes = ['time','sun','window','solarOffset']

export const sceneWindows = {
  day: {min:'03:00',max:'13:00',time:'07:30',earliest:'06:00',latest:'09:00'},
  night: {min:'13:30',max:'01:00',time:'21:00',earliest:'17:00',latest:'23:00'},
}

export function clockMinutes(value) {
  const match = typeof value === 'string' && /^(\d{2}):(\d{2})$/.exec(value)
  if (!match) return
  const hour = Number(match[1])
  const minute = Number(match[2])
  if (hour < 24 && minute < 60) return hour * 60 + minute
}

// The scene day starts at 03:00. Night hours after midnight belong to the previous evening.
function sceneMinutes(time) {
  const minutes = clockMinutes(time)
  if (minutes === undefined) return
  return minutes < 180 ? minutes + 1440 : minutes
}

export function sceneTime(scene,time) {
  const minutes = sceneMinutes(time)
  const {min,max} = sceneWindows[scene]
  if (minutes >= sceneMinutes(min) && minutes <= sceneMinutes(max)) return minutes
}

export function validSceneSchedule(settings,scene) {
  const mode = settings[scene + 'SceneMode']
  if (mode === undefined || mode === 'sun') return true
  if (mode === 'time') return sceneTime(scene,settings[scene + 'SceneTime']) !== undefined
  if (mode === 'solarOffset') {
    const event = settings[scene + 'SceneSolarEvent']
    const offset = settings[scene + 'SceneOffsetMinutes']
    return ['sunrise','sunset'].includes(event) && Number.isInteger(offset) && Math.abs(offset) <= 720
  }
  if (mode !== 'window') return false
  const earliest = sceneTime(scene,settings[scene + 'SceneEarliest'])
  const latest = sceneTime(scene,settings[scene + 'SceneLatest'])
  return earliest !== undefined && latest !== undefined && earliest <= latest
}

export function sceneDue(settings,scene,time,elevation,solarClock) {
  const now = sceneTime(scene,time)
  if (now === undefined) return false
  const mode = settings[scene + 'SceneMode']
  const threshold = (scene === 'night' ? settings.nightSunElevation : undefined) ?? settings.sceneSunElevation ?? 0
  const bySun = elevation !== undefined && (scene === 'day' ? elevation > threshold : elevation <= threshold)
  if (mode === 'sun') return bySun
  if (mode === 'solarOffset') return solarOffsetDue(settings,scene,time,solarClock)
  if (mode === 'time') return now >= sceneTime(scene,settings[scene + 'SceneTime'])
  return now >= sceneTime(scene,settings[scene + 'SceneLatest']) ||
    (bySun && now >= sceneTime(scene,settings[scene + 'SceneEarliest']))
}

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const HORIZON = -0.833

function solarOffsetDue(settings,scene,time,{at,location,timeZone} = {}) {
  if (!location || !validSceneSchedule(settings,scene)) return false
  const offset = settings[scene + 'SceneOffsetMinutes'] * MINUTE
  const sunrise = settings[scene + 'SceneSolarEvent'] === 'sunrise'
  const {min} = sceneWindows[scene]
  const date = localSolarTime(at,timeZone).slice(0,10)
  const startDate = time < min ? new Date(Date.parse(date) - DAY).toISOString().slice(0,10) : date
  const start = solarTimestamp(startDate + 'T' + min,timeZone)
  // Look back from now over the eligible part of this scene's window, shifted by the offset.
  const from = start - offset
  const until = at - offset
  const {latitude,longitude} = location
  const isAbove = instant => sunPosition(latitude,longitude,instant).elevation > HORIZON
  let previous = isAbove(from - 1)
  for (let instant = from; instant <= until; instant = Math.min(instant + MINUTE,until)) {
    const current = isAbove(instant)
    if (current !== previous && current === sunrise) return true
    if (instant === until) break
    previous = current
  }
  return false
}
