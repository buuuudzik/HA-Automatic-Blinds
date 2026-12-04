import {COMMAND_SETTLE_MS, POSITION_TOLERANCE, toDevicePosition} from './core.mjs'

const moving = state => state === 'opening' || state === 'closing'
const available = state => state && !['unknown','unavailable'].includes(state.state)
const endpoint = state => state === 'open' || state === 'closed'
const position = state => {
  const value = state.attributes?.current_position
  return Number.isFinite(value) && value >= 0 && value <= 100 ? value : undefined
}

export function coverMovement(previous,next,event,now) {
  if (!available(previous) || !available(next)) return null
  const from = position(previous)
  const to = position(next)
  const measured = from !== undefined && to !== undefined
  const phase = previous.state !== next.state && moving(next.state) ? next.state : undefined
  const endpointChanged = !measured && endpoint(previous.state) && endpoint(next.state) && previous.state !== next.state
  if (!(measured && from !== to) && !phase && !endpointChanged) return null

  const time = Date.parse(event.time_fired ?? next.last_updated)
  return {
    at:Number.isFinite(time) ? Math.min(time,now) : now,
    from, to, phase, state:next.state, context:next.context ?? event.context,
  }
}

function matchesContext(command,movement) {
  const contextId = command.context?.id
  return contextId && [movement.context?.id,movement.context?.parent_id].includes(contextId)
}

function headsToward(command,movement,blind) {
  const {from,to,phase,state} = movement
  const target = command.position
  const before = from ?? (Number.isFinite(command.previous) ? toDevicePosition(blind,command.previous) : undefined)
  if (phase && before !== undefined) {
    const opening = blind.positionInversed ? target > before : target < before
    if (target === before || phase !== (opening ? 'opening' : 'closing')) return false
  }
  if (from !== undefined && to !== undefined && to !== from) {
    const distanceBefore = Math.abs(from - target)
    const distanceAfter = Math.abs(to - target)
    return distanceAfter < distanceBefore || (distanceAfter <= POSITION_TOLERANCE && distanceBefore > POSITION_TOLERANCE)
  }
  if (phase) return before !== undefined
  return (state === 'open' && target === toDevicePosition(blind,0)) ||
    (state === 'closed' && target === toDevicePosition(blind,100))
}

export function isCommandMovement(movement,blind,history) {
  let recent
  for (const command of history) {
    if (command.entityId !== blind.entityId || !Number.isFinite(command.position) ||
        !['accepted','unknown'].includes(command.status)) continue
    const age = movement.at - Date.parse(command.sentAt ?? command.at)
    // HA can publish the state change in the same millisecond as the service starts.
    if (!Number.isFinite(age) || age < 0) continue
    if (matchesContext(command,movement)) return command.trigger !== 'manual'
    if (!recent && age <= COMMAND_SETTLE_MS) recent = command
  }
  if (!recent || recent.trigger === 'manual') return false
  if (movement.context?.user_id && movement.context.user_id !== recent.context?.user_id) return false
  return headsToward(recent,movement,blind)
}
