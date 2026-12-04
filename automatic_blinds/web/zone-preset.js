export const presetIcons = {
  blinds:'blinds', sun:'white-balance-sunny', moon:'weather-night',
  compass:'compass-outline', clock:'clock-outline', overview:'view-grid-outline',
}

export function presetIcon(preset) {
  return Object.hasOwn(presetIcons,preset.icon) ? preset.icon : 'blinds'
}
