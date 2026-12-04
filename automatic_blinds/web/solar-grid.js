export const BANDS = 18
export const SEGMENTS = 96
export const CELLS = BANDS * SEGMENTS
export const ELEVATION_STEP = 90 / BANDS
export const AZIMUTH_STEP = 360 / SEGMENTS
export const EMPTY_MASK = '0'.repeat(CELLS)
export const MAX_CONFIG_BYTES = 12 * 1024 * 1024
export const MAX_IMAGE_LENGTH = 600_000
export const normalizeAzimuth = degrees => (degrees % 360 + 360) % 360

export const SOLAR_LEVEL_COLORS = ['','#f2ca52','#e98432','#d94d47']

export function angleDiff(azimuth,direction) {
  const diff = normalizeAzimuth(azimuth - direction + 180) - 180
  return diff === -180 ? 180 : diff
}

export function shadeLevels(zone) {
  return [0,zone.shadeLow ?? 30,zone.shadeMedium ?? 65,zone.shadeHigh ?? 100]
}

export function solarGeometry(zone,includePreview = false) {
  const map = zone.solarMap
  if (map?.enabled || (includePreview && map?.windows.some(window => /[1-3]/.test(window.mask)))) {
    return {windows:map.windows,source:map.enabled ? 'mapEnabled' : 'mapPreview'}
  }
  if (zone.sunConfig) return {range:zone.sunConfig,source:'angles'}
}

export function solarExposure(geometry,azimuth,elevation) {
  if (!geometry) return {level:0,reason:'no solar settings'}
  if (geometry.windows) {
    const level = windowLevel(geometry.windows,solarCell(azimuth,elevation))
    return {level,reason:level ? `sun in combined window map (level ${level}) → shading` : 'sun outside the combined window map'}
  }
  const range = geometry.range
  const difference = angleDiff(azimuth,range.azimuthDirection)
  if (difference < range.azimuthMinOffset || difference > range.azimuthMaxOffset) {
    return {level:0,reason:`sun outside window (azimuth ${Math.round(azimuth)}°)`}
  }
  if (elevation < 0 || elevation < range.elevationMin || elevation > range.elevationMax) {
    return {level:0,reason:`sun outside elevation range (${Math.round(elevation)}°)`}
  }
  return {level:elevation < 15 ? 3 : elevation < 30 ? 2 : 1,reason:'sun in window → shading'}
}

export function solarCell(azimuth, elevation) {
  if (!Number.isFinite(azimuth) || !Number.isFinite(elevation) || elevation < 0 || elevation > 90) return -1
  const band = Math.min(BANDS - 1, Math.floor(elevation / ELEVATION_STEP))
  return band * SEGMENTS + Math.floor(normalizeAzimuth(azimuth) / AZIMUTH_STEP)
}

export function windowLevel(windows,index) {
  if (index < 0 || index >= CELLS) return 0
  let level = 0
  for (const {mask} of windows) level = Math.max(level, Number(mask[index]))
  return level
}

export function combineWindows(windows) {
  return Array.from({length:CELLS},(_,index) => windowLevel(windows,index)).join('')
}

// The angle-based controller accepts offsets relative to the window direction.
export function continuousSolarRange(settings) {
  if (!settings) return null
  const {azimuthDirection,azimuthMinOffset,azimuthMaxOffset,elevationMin,elevationMax} = settings
  if (![azimuthDirection,azimuthMinOffset,azimuthMaxOffset,elevationMin,elevationMax].every(Number.isFinite)) return null
  const low = Math.max(-180,azimuthMinOffset)
  const high = Math.min(180,azimuthMaxOffset)
  const lower = Math.max(0,elevationMin)
  const upper = Math.min(90,elevationMax)
  if (low > high || lower > upper) return null
  return {
    start:normalizeAzimuth(azimuthDirection + low),
    span:high - low,
    lower, upper,
  }
}
