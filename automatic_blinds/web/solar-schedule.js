import {shadeLevels,solarExposure,solarGeometry,SOLAR_LEVEL_COLORS} from './solar-grid.js'
import {localSolarTime,solarDayPath} from './sun-paths.js'

const SLOT_MINUTES = 1
const SLOT_TIME = SLOT_MINUTES * 60_000
const CHART_WIDTH = 960
const CHART_HEIGHT = 32

let lastPath, lastPathKey, lastModel, lastZoneList, lastRange, lastModelPath

function schedulePath({location,timeZone},now) {
  if (!location) return
  const date = localSolarTime(now,timeZone).slice(0,10)
  const key = JSON.stringify([location,timeZone,date])
  if (key !== lastPathKey) {
    lastPath = solarDayPath(location,timeZone,date,SLOT_MINUTES)
    lastPathKey = key
  }
  return lastPath
}

function minuteOfDay(value) {
  const match = /^(\d\d):(\d\d)$/.exec(value)
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) return NaN
  return Number(match[1]) * 60 + Number(match[2])
}

export function buildSolarSchedule(zones,path,timeZone,from,to) {
  const format = new Intl.DateTimeFormat('sv-SE',{timeZone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'})
  const start = minuteOfDay(from), end = minuteOfDay(to)
  const valid = start < end
  const slots = (path?.points ?? []).map(point => {
    const local = format.format(point.time)
    const minute = minuteOfDay(local)
    const overlap = valid ? Math.max(0,Math.min(end,minute + SLOT_MINUTES) - Math.max(start,minute)) : 0
    return {...point,local,overlap}
  })
  const rows = zones.map(zone => {
    const geometry = solarGeometry(zone,true)
    const percentages = shadeLevels(zone)
    const intervals = []
    let max = 0, sunMinutes = 0
    const levels = geometry ? slots.map(slot => {
      const {level} = solarExposure(geometry,slot.azimuth,slot.elevation)
      if (slot.overlap && level) {
        max = Math.max(max,level)
        sunMinutes += slot.overlap
      }
      const previous = intervals.at(-1)
      if (previous?.level === level) previous.until = slot.time + SLOT_TIME
      else intervals.push({level,from:slot.time,until:slot.time + SLOT_TIME})
      return level
    }) : []
    return {id:String(zone.id),name:zone.name,source:geometry?.source,percentages,levels,intervals,max,sunMinutes}
  })
  const calm = valid ? rows.filter(row => row.source && row.max <= 1)
    .sort((a,b) => a.max-b.max || a.sunMinutes-b.sunMinutes)
    .slice(0,3) : []
  return {date:path?.date,valid,slots,rows,calm}
}

export function solarScheduleView(zones,environment,{t,escape,from,to,language,now}) {
  const path = schedulePath(environment,now)
  const rangeKey = from + '-' + to
  if (lastZoneList !== zones || lastModelPath !== path || lastRange !== rangeKey) {
    lastModel = buildSolarSchedule(zones,path,environment.timeZone,from,to)
    lastZoneList = zones
    lastModelPath = path
    lastRange = rangeKey
  }
  const model = lastModel
  const label = key => escape(t(key))
  const time = new Intl.DateTimeFormat(language,{timeZone:environment.timeZone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'})
  const levelName = level => label('scheduleLevel' + level)
  const percent = value => escape(new Intl.NumberFormat(language,{style:'percent'}).format(value/100))
  const chart = (kind,index) => `<canvas width="${CHART_WIDTH}" height="${CHART_HEIGHT}" data-schedule-${kind}="${index}" aria-hidden="true"></canvas>`
  const range = model.valid ? model.calm.length ?
    `<p><strong>${label('scheduleCalm')}</strong> · ${model.calm.map(row => escape(row.name)).join(', ')}</p>` :
    `<p class="muted">${label('scheduleNoCalm')}</p>` : `<p class="notice">${label('scheduleInvalidRange')}</p>`
  const content = !path ? `<p class="notice">${label('mapNoLocation')}</p>` : !zones.length ?
    `<p class="muted">${label('scheduleNoZones')}</p>` : `
    <div class="schedule-controls">
      <label class="editor-field">${label('scheduleFrom')}<input type="time" id="schedule-from" value="${escape(from)}"></label>
      <label class="editor-field">${label('scheduleTo')}<input type="time" id="schedule-to" value="${escape(to)}"></label>
    </div>
    ${range}
    <ul class="schedule-legend">${[0,1,2,3].map(level =>
      `<li><span class="schedule-swatch schedule-level-${level}" aria-hidden="true"></span>${levelName(level)}</li>`).join('')}</ul>
    <div class="table-wrap schedule-scroll">
      <table class="schedule-table">
        <thead><tr><th scope="col">${label('zone')}</th><th scope="col">${chart('axis',0)}<span class="sr-only">${label('scheduleTimeline')}</span></th>
          <th scope="col">${label('scheduleSelected')}</th></tr></thead>
        <tbody>${model.rows.map((row,index) => `
          <tr>
            <th scope="row">${escape(row.name)}${row.source ? `<small>${label('scheduleSource-' + row.source)}</small>` : ''}</th>
            <td>${row.source ? chart('row',index) : `<span class="muted">${label('scheduleNoGeometry')}</span>`}</td>
            <td>${row.source && model.valid ? `
              <span class="schedule-result"><span class="schedule-swatch schedule-level-${row.max}" aria-hidden="true"></span>
                ${levelName(row.max)}${row.max ? ' · ' + percent(row.percentages[row.max]) : ''}</span>
              ${row.sunMinutes ? `<small>${row.sunMinutes} min · ${label('scheduleDirectSun')}</small>` : ''}
              ` : '—'}</td>
          </tr>`).join('')}
        </tbody>
      </table>
    </div>
    <details class="schedule-details" id="schedule-details"><summary>${label('scheduleIntervals')}</summary>
      <dl>${model.rows.filter(row => row.source).map(row => {
        const intervals = row.intervals.filter(interval => interval.level)
        return `<div><dt>${escape(row.name)}</dt><dd>${intervals.length ? intervals.map(interval =>
          `<span><span class="schedule-swatch schedule-level-${interval.level}" aria-hidden="true"></span>
          ${escape(time.format(interval.from))}–${escape(time.format(interval.until))}
          · ${levelName(interval.level)} · ${percent(row.percentages[interval.level])}</span>`).join('') : levelName(0)}</dd></div>`
      }).join('')}</dl>
    </details>`
  return {
    html:`<section class="panel solar-schedule"><div class="zone-head"><h2>${label('solarSchedule')}</h2>
      ${model.date ? `<span class="muted">${escape(model.date)} · ${escape(environment.timeZone ?? '')}</span>` : ''}</div>
      <p class="muted">${label('scheduleHint')}</p>${content}</section>`,
    paint(root) {paintSchedule(root,model,now,level => t('scheduleLevel' + level),time)},
  }
}

function paintSchedule(root,model,now,levelName,time) {
  const {slots,rows} = model
  const axis = root.querySelector('[data-schedule-axis]')
  if (!axis || !slots.length) return
  const colors = getComputedStyle(axis)
  const ink = colors.color
  const edge = colors.borderTopColor
  const fill = colors.backgroundColor
  const current = '#39866f'
  const width = CHART_WIDTH / slots.length
  const ticks = slots.flatMap((slot,index) => slot.local.endsWith(':00') ? [{slot,index}] : [])
  const clock = axis.getContext('2d')
  clock.font = '15px system-ui'
  clock.fillStyle = ink
  clock.textBaseline = 'middle'
  for (const {slot,index} of ticks) {
    if (Number(slot.local.slice(0,2)) % 2 !== 0) continue
    const x = index * width
    clock.fillText(slot.local.slice(0,2),x + 2,CHART_HEIGHT/2)
  }
  for (const canvas of root.querySelectorAll('[data-schedule-row]')) {
    const row = rows[Number(canvas.dataset.scheduleRow)]
    const g = canvas.getContext('2d')
    let start = 0
    for (let index = 1; index <= slots.length; index++) {
      if (row.levels[index] === row.levels[start] && Boolean(slots[index]?.overlap) === Boolean(slots[start].overlap)) continue
      g.globalAlpha = model.valid && !slots[start].overlap ? .42 : 1
      g.fillStyle = SOLAR_LEVEL_COLORS[row.levels[start]] || fill
      const x = Math.round(start * width)
      g.fillRect(x,4,Math.round(index*width)-x,CHART_HEIGHT-8)
      start = index
    }
    g.globalAlpha = 1
    g.fillStyle = edge
    for (const {index} of ticks) g.fillRect(Math.round(index*width),4,1,CHART_HEIGHT-8)
    const nowX = (now - slots[0].time) / SLOT_TIME * width
    if (nowX >= 0 && nowX < CHART_WIDTH) {
      g.fillStyle = current
      g.fillRect(Math.round(nowX),1,2,CHART_HEIGHT-2)
    }
    canvas.onpointermove = event => {
      const slot = Math.min(slots.length - 1,Math.max(0,Math.floor(event.offsetX / canvas.clientWidth * slots.length)))
      const level = row.levels[slot]
      canvas.title = `${time.format(slots[slot].time)} · ${levelName(level)}${level ? ' · ' + row.percentages[level] + '%' : ''}`
    }
  }
}
