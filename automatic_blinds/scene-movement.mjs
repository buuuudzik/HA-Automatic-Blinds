export const DEFAULT_SHADE_DELAY = 15
export const DEFAULT_TRAVEL_SECONDS = 30
export const DEFAULT_SCENE_LIMIT = 4

export const shadeDelayMinutes = (zone,settings) => zone.shadeDelayMinutes ?? settings.shadeDelayMinutes ?? DEFAULT_SHADE_DELAY

export const bedroomDistance = zone => zone.isBedroom ? 0 : zone.bedroomDistance ?? 1

export function sceneGroups(entries,scene,settings) {
  if (!entries.length) return []
  const direction = scene === 'day' ? -1 : 1
  const sorted = [...entries].sort((a,b) => direction * (a.distance-b.distance))
  if (settings.sceneGrouping === 'all') return [sorted]
  if (settings.sceneGrouping === 'bedroom') {
    return [
      sorted.filter(entry => scene === 'day' ? entry.distance !== 0 : entry.distance === 0),
      sorted.filter(entry => scene === 'day' ? entry.distance === 0 : entry.distance !== 0),
    ].filter(group => group.length)
  }
  const limit = settings.sceneMaxConcurrent ?? DEFAULT_SCENE_LIMIT
  return Array.from({length:Math.ceil(sorted.length/limit)},(_,index) =>
    sorted.slice(index*limit,(index+1)*limit))
}
