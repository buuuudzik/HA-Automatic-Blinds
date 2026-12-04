import {
  AZIMUTH_STEP, BANDS, CELLS, ELEVATION_STEP, EMPTY_MASK, MAX_IMAGE_LENGTH, SEGMENTS,
  combineWindows, continuousSolarRange, normalizeAzimuth, solarCell,
} from './solar-grid.js'
import {currentSun,localSolarTime,PATH_COLORS,pathsFor,solarDayPath,solarTimestamp,sunPosition} from './sun-paths.js'
import {drawSunFlare} from './sun-marker.js'

const SIZE = 660
const CENTER = SIZE / 2
const RADIUS = CENTER - 25
const RAD = Math.PI / 180
const COLORS = ['transparent','#ffdf4485','#ff8b38a0','#ec504bc0']
const RANGE_COLOR = '#62e1ff'
const directions = [['north',0],['east',90],['south',180],['west',270]]
const newWindow = name => ({name, mask:EMPTY_MASK, rotation:0, projection:'panorama', crop:{x:.5,y:.5,zoom:1}})

function point(azimuth,elevation) {
  const angle = azimuth * RAD
  const radius = (1 - elevation / 90) * RADIUS
  return [CENTER + Math.sin(angle) * radius,CENTER - Math.cos(angle) * radius]
}

function decode(cell) {
  return [cell % SEGMENTS * AZIMUTH_STEP,Math.floor(cell / SEGMENTS) * ELEVATION_STEP]
}

function canvas(width,height = width) {
  const node = document.createElement('canvas')
  node.width = width
  node.height = height
  return node
}

async function prepareImage(file) {
  if (!file.type.startsWith('image/') || file.size > 30 * 1024 * 1024) throw Error('mapInvalidImage')
  const url = URL.createObjectURL(file)
  try {
    const source = new Image()
    source.src = url
    await source.decode()
    if (source.naturalWidth * source.naturalHeight > 80_000_000) throw Error('mapInvalidImage')
    const projection = Math.abs(source.naturalWidth / source.naturalHeight - 2) < .15 ? 'panorama' : 'circle'
    for (const limit of [1600,1200,900,640]) {
      const ratio = Math.min(1,limit / Math.max(source.naturalWidth,source.naturalHeight))
      const out = canvas(Math.max(1,Math.round(source.naturalWidth * ratio)),Math.max(1,Math.round(source.naturalHeight * ratio)))
      out.getContext('2d').drawImage(source,0,0,out.width,out.height)
      const image = out.toDataURL('image/jpeg',.84)
      if (image.length <= MAX_IMAGE_LENGTH) return {image,projection}
    }
    throw Error('mapInvalidImage')
  } finally {
    URL.revokeObjectURL(url)
  }
}

function polarPanorama(image) {
  const SIZE = RADIUS * 2
  const src = canvas(image.naturalWidth,image.naturalHeight)
  const source = src.getContext('2d',{willReadFrequently:true})
  source.drawImage(image,0,0)
  const pixels = source.getImageData(0,0,src.width,src.height).data
  const output = canvas(SIZE)
  const context = output.getContext('2d')
  const projected = context.createImageData(SIZE,SIZE)
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const dx = x + .5 - RADIUS
      const dy = y + .5 - RADIUS
      const distance = Math.hypot(dx,dy) / RADIUS
      if (distance > 1) continue
      const angle = normalizeAzimuth(Math.atan2(dx,-dy) / RAD)
      const sx = Math.floor(angle / 360 * src.width)
      const sy = Math.floor(distance * (src.height - 1) / 2)
      const from = (sy * src.width + sx) * 4
      const to = (y * SIZE + x) * 4
      projected.data[to] = pixels[from]
      projected.data[to + 1] = pixels[from + 1]
      projected.data[to + 2] = pixels[from + 2]
      projected.data[to + 3] = 255
    }
  }
  context.putImageData(projected,0,0)
  return output
}

function sourcePhoto(g,win,image,projected) {
  if (!image || !win) return
  g.save()
  g.translate(CENTER,CENTER)
  g.rotate(win.rotation * RAD)
  if (win.projection === 'panorama' && projected) {
    g.drawImage(projected,-RADIUS,-RADIUS)
  } else {
    const {x,y,zoom} = win.crop
    const base = Math.min(image.width,image.height) / zoom
    const left = Math.max(0,Math.min(image.width - base,x * image.width - base / 2))
    const top = Math.max(0,Math.min(image.height - base,y * image.height - base / 2))
    g.drawImage(image,left,top,base,base,-RADIUS,-RADIUS,2 * RADIUS,2 * RADIUS)
  }
  g.restore()
}

function sky(g) {
  g.save()
  g.beginPath()
  g.arc(CENTER,CENTER,RADIUS,0,Math.PI * 2)
  g.clip()
  g.fillStyle = '#203b39'
  g.fillRect(0,0,SIZE,SIZE)
}

function annularSector(start,span,lower,upper) {
  const shape = new Path2D()
  const outer = RADIUS * (1 - lower / 90)
  const inner = RADIUS * (1 - upper / 90)
  const from = (start - 90) * RAD
  const to = from + span * RAD
  if (span === 360) {
    shape.arc(CENTER,CENTER,outer,from,to)
    shape.moveTo(CENTER + inner * Math.cos(to),CENTER + inner * Math.sin(to))
    if (inner > 0) shape.arc(CENTER,CENTER,inner,to,from,true)
  } else if (span === 0) {
    shape.moveTo(...point(start,lower))
    shape.lineTo(...point(start,upper))
  } else {
    shape.arc(CENTER,CENTER,outer,from,to)
    if (inner > 0) shape.arc(CENTER,CENTER,inner,to,from,true)
    else shape.lineTo(CENTER,CENTER)
    shape.closePath()
  }
  return shape
}

const cells = Array.from({length:CELLS})
function drawMask(g,mask) {
  for (let i = 0; i < CELLS; i++) {
    if (mask[i] === '0') continue
    const [azimuth,elevation] = decode(i)
    cells[i] ??= annularSector(azimuth,AZIMUTH_STEP,elevation,elevation + ELEVATION_STEP)
    g.fillStyle = COLORS[Number(mask[i])]
    g.fill(cells[i])
  }
}

function drawRange(g,range,mapActive,compact = false) {
  if (!range) return
  const {start,span,lower,upper} = range
  const shape = annularSector(start,span,lower,upper)
  g.save()
  if (!mapActive) {
    g.fillStyle = '#4cd9ff45'
    g.fill(shape)
  } else {
    g.setLineDash(compact ? [14,10] : [5,4])
  }
  g.lineWidth = compact ? 8 : 3
  g.strokeStyle = RANGE_COLOR
  g.stroke(shape)
  g.restore()
}

function drawPath(g,path,width) {
  g.beginPath()
  let tracing = false
  for (const sun of path.points) {
    if (sun.elevation < -5) {tracing = false; continue}
    const next = point(sun.azimuth,sun.elevation)
    if (tracing) g.lineTo(...next)
    else g.moveTo(...next)
    tracing = true
  }
  g.strokeStyle = PATH_COLORS[path.key]
  g.lineWidth = width
  g.setLineDash(path.key === 'todayPath' ? [] : [5,4])
  g.stroke()
  g.setLineDash([])
}

function drawSun(g,sun,compact = false) {
  if (!Number.isFinite(sun?.azimuth) || !Number.isFinite(sun?.elevation) || sun.elevation > 90) return
  const position = point(sun.azimuth,Math.max(sun.elevation,compact ? 5 : 0))
  drawSunFlare(g,...position,compact ? 63 : 33,sun.elevation < 0)
}

function drawCompass(g,color,compact = false) {
  g.lineWidth = compact ? 5 : 2
  g.strokeStyle = '#789690'
  g.beginPath()
  g.arc(CENTER,CENTER,RADIUS,0,Math.PI * 2)
  g.stroke()
  g.font = `bold ${compact ? 45 : 15}px system-ui`
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  g.fillStyle = color
  const inset = compact ? 8 : -4
  for (const [direction,azimuth] of directions) {
    const label = direction[0].toUpperCase()
    const position = point(azimuth,inset)
    if (compact) {
      g.lineWidth = 6
      g.strokeStyle = '#203b39'
      g.strokeText(label,...position)
    }
    g.fillText(label,...position)
  }
}

const assets = new Map()
function loadPhoto(url) {
  if (!assets.has(url)) {
    if (assets.size >= 12) assets.delete(assets.keys().next().value)
    const source = new Image()
    source.src = url
    assets.set(url,source.decode().then(() => ({source})).catch(() => null))
  }
  return assets.get(url)
}

export function solarRangeLabel(settings) {
  const range = continuousSolarRange(settings)
  if (!range) return ''
  const degrees = value => String(Math.round(value * 100) / 100) + '°'
  const {start,span,lower,upper} = range
  const azimuth = span === 360 ? '0°–360°' : degrees(start) + '–' + degrees(normalizeAzimuth(start + span))
  return `Az ${azimuth} · El ${degrees(lower)}–${degrees(upper)}`
}

const previewRevision = new WeakMap()
export function drawZonePreview(node,zone,environment) {
  const {solarMap,sunConfig} = zone
  const win = solarMap?.windows.find(window => window.image)
  const mask = solarMap ? combineWindows(solarMap.windows) : EMPTY_MASK
  const range = continuousSolarRange(sunConfig)
  const path = pathsFor(environment).find(path => path.key === 'todayPath')
  const revision = Symbol()
  previewRevision.set(node,revision)

  function paint(photo) {
    if (previewRevision.get(node) !== revision || !node.isConnected) return
    const g = node.getContext('2d')
    const scale = node.width / SIZE
    g.setTransform(scale,0,0,scale,0,0)
    g.clearRect(0,0,SIZE,SIZE)
    sky(g)
    sourcePhoto(g,win,photo?.source,photo?.panorama)
    drawMask(g,mask)
    drawRange(g,range,solarMap?.enabled,true)
    if (path) drawPath(g,path,7)
    g.restore()
    drawCompass(g,'#fff',true)
    drawSun(g,currentSun(environment),true)
  }

  paint()
  if (win) {
    void loadPhoto(win.image).then(photo => {
      if (!photo || !node.isConnected || previewRevision.get(node) !== revision) return
      if (win.projection === 'panorama') photo.panorama ??= polarPanorama(photo.source)
      paint(photo)
    })
  }
}

export function createSolarMap(dialog,{t,escape,icon}) {
  let model, index, combined, edit, apply, zone, environment, settings
  let brush = 2
  let calibrate = false
  let reference = 0
  let cursor = -1
  let stroke
  let undo = []
  let currentImage
  let sourceImage
  let projection
  let loading = false
  let issue = ''
  let paths = []
  let simulationTime = ''
  let manualSun, manualAngles = {azimuth:'0',elevation:'0'}, simulationIssue = ''
  let simulatedSun
  let simulatedPath
  let simulationPathKey
  let frame

  const field = (label, markup) => `<label class="editor-field">${escape(t(label))}${markup}</label>`
  const action = (name,label,symbol) => `<button type="button" data-map="${name}">${icon(symbol)}${escape(t(label))}</button>`
  const option = (value,label,selected) => `<option value="${value}" ${selected ? 'selected' : ''}>${escape(label)}</option>`
  const toggle = (id,label,checked) => `<label class="editor-check"><input id="${id}" type="checkbox" ${checked ? 'checked' : ''}>${escape(t(label))}</label>`
  const active = () => model.windows[index]
  const polar = () => dialog.querySelector('canvas')

  function updateSimulation() {
    simulatedSun = undefined
    if (!simulationTime || !environment.location) return
    const {location,timeZone} = environment
    const time = solarTimestamp(simulationTime,timeZone)
    if (!Number.isFinite(time)) return
    simulatedSun = sunPosition(location.latitude,location.longitude,time)
    const date = simulationTime.split('T')[0]
    const key = JSON.stringify([location,timeZone,date])
    if (key !== simulationPathKey) {
      simulatedPath = solarDayPath(location,timeZone,date)
      simulationPathKey = key
    }
  }

  const displayedSun = () => manualSun ?? (simulationTime ? simulatedSun : currentSun(environment))

  function render() {
    const win = active()
    dialog.innerHTML = `<header class="zone-head"><h2 id="solar-map-title">${icon('sun')}${escape(t('zoneMap'))} · ${escape(zone)}</h2>
      ${action('close','mapClose','close')}</header>
      <div class="solar-layout">
        <div class="solar-figure">
          <canvas width="${SIZE}" height="${SIZE}" tabindex="0" aria-label="${escape(t('mapCanvasLabel'))}"></canvas>
          <div class="solar-legend">${Object.entries(PATH_COLORS).map(([key]) =>
            `<span data-path-key="${key}"><b></b><small></small></span>`).join('')}</div>
          <p class="solar-range-readout" id="map-range" hidden></p>
          <p class="muted" id="map-location-hint" hidden></p>
          <output class="solar-cell-status"></output>
        </div>
        <div class="solar-tools">
          <fieldset>
            <legend>${escape(t('mapSimulation'))}</legend>
            <output id="map-current-position" class="solar-sun-status"></output>
            <div class="actions">${action('live','mapLive','sun')}</div>
            <div class="solar-angles">
              ${field('mapSimulationAzimuth',`<input id="map-sim-azimuth" type="number" min="0" max="360" step="any" value="${escape(manualAngles.azimuth)}">`)}
              ${field('mapSimulationElevation',`<input id="map-sim-elevation" type="number" min="-90" max="90" step="any" value="${escape(manualAngles.elevation)}">`)}
            </div>
            <div class="actions">${action('position','mapSimulationPosition','target')}</div>
            ${environment.location ? `
              ${field('mapSimulationTime',`<input id="map-simulation-time" type="datetime-local" value="${escape(simulationTime || localSolarTime(Date.now(),environment.timeZone))}" aria-describedby="map-simulation-zone">`)}
              <small class="muted" id="map-simulation-zone">${escape(environment.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone)}</small>
              <div class="actions">${action('date','mapSimulationByDate','clock')}</div>` : ''}
            <output id="map-sun-status" class="solar-sun-status" aria-live="polite"></output>
          </fieldset>
          ${model.windows.length ? field('mapWindow',`<select id="map-window">${model.windows.map((w,i) => option(i,w.name || t('mapWindow') + ' ' + (i + 1),index === i)).join('')}</select>`) : ''}
          ${model.windows.length ? toggle('map-combined','combinedMap',combined) : ''}
          ${edit ? `${toggle('map-enabled','mapUseForControl',model.enabled)}
          <div class="actions">${action('add','mapAddWindow','add')}${action('remove','mapRemoveWindow','trash')}</div>
          <fieldset ${win ? '' : 'disabled'}>
            ${field('mapWindow',`<input id="map-name" value="${escape(win?.name ?? '')}" maxlength="100">`)}
            ${field('mapImage',`<input id="map-image" type="file" accept="image/*" ${loading ? 'disabled' : ''}>`)}
            ${win?.image ? action('removeImage','mapRemoveImage','trash') : ''}
            ${field('mapProjection',`<select id="map-projection">
              ${option('panorama',t('mapPanorama'),win?.projection === 'panorama')}
              ${option('circle',t('mapCircle'),win?.projection === 'circle')}</select>`)}
            ${win?.projection === 'circle' ? Object.entries({x:'mapCropX',y:'mapCropY',zoom:'mapZoom'}).map(([key,label]) =>
              field(label,`<input id="map-crop-${key}" type="range" min="${key === 'zoom' ? 1 : 0}" max="${key === 'zoom' ? 6 : 1}" step=".01" value="${win.crop[key]}">`)).join('') : ''}
            ${field('mapRotation',`<input id="map-rotation" type="range" min="0" max="359.9" step=".1" value="${win?.rotation ?? 0}">`)}
            ${field('mapDirection',`<select id="map-direction">${directions.map(([key,value]) => option(value,t(key),value === reference)).join('')}</select>`)}
            ${action('calibrate','mapCalibrate','compass')}
            ${field('mapBrush',`<select id="map-brush">${[0,1,2,3].map(value => option(value,t('mapLevel' + value),brush === value)).join('')}</select>`)}
            <div class="actions">${action('undo','mapUndo','history')}${action('clear','mapClear','trash')}</div>
          </fieldset>` : ''}
          <p class="muted" id="map-hint"></p>
          <p class="notice" role="alert" id="map-issue" hidden></p>
          ${edit ? `<button type="button" data-map="apply">${icon('save')}${escape(t('mapApply'))}</button>` : ''}
        </div>
      </div>`
    updateStatus()
    requestDraw()
  }

  function updateSunStatus() {
    const status = dialog.querySelector('#map-sun-status')
    const describe = (sun,label) => sun ?
      `${t(label)} · Az ${sun.azimuth.toFixed(1)}° · El ${sun.elevation.toFixed(1)}°${sun.elevation < 0 ? ' · ' + t('mapBelowHorizon') : ''}` :
      t('mapSunUnavailable')
    const liveStatus = dialog.querySelector('#map-current-position')
    const liveText = describe(currentSun(environment),'mapLiveSun')
    if (liveStatus.textContent !== liveText) liveStatus.textContent = liveText
    const text = simulationIssue ? t(simulationIssue) : manualSun || simulationTime ?
      (displayedSun() ? describe(displayedSun(),manualSun ? 'mapManualSun' : 'mapSimulatedSun') : t('mapInvalidTime')) : ''
    if (status.textContent !== text) status.textContent = text
    dialog.querySelector('[data-map="live"]').disabled = !simulationTime && !manualSun && !simulationIssue
    for (const path of paths) {
      const item = dialog.querySelector(`[data-path-key="${path.key}"]`)
      const simulated = path.key === 'todayPath' && simulatedSun
      item.querySelector('b').textContent = t(simulated ? 'mapSimulatedPath' : path.key)
      item.querySelector('small').textContent = ' ' + (simulated ? simulatedPath.date : path.date)
    }
  }

  function updateStatus() {
    const map = active()
    const issueNode = dialog.querySelector('#map-issue')
    issueNode.hidden = !issue
    issueNode.textContent = issue ? t(issue) : ''
    const hint = calibrate ? 'mapClickDirection' : combined ? 'mapCombinedHint' : edit ? 'mapPaintHint' : 'mapPreviewHint'
    dialog.querySelector('#map-hint').textContent = model.windows.length ? t(hint) : ''
    for (const [action,disabled] of [
      ['remove',!map || loading],['add',model.windows.length >= 12 || loading],
      ['apply',loading],['undo',!undo.length || combined],['clear',combined],
    ]) {
      const control = dialog.querySelector(`[data-map="${action}"]`)
      if (control) control.disabled = disabled
    }
    const mask = combined ? combineWindows(model.windows) : map?.mask ?? EMPTY_MASK
    const count = mask.replaceAll('0','').length
    const [azimuth,elevation] = cursor < 0 ? [0,0] : decode(cursor)
    const text = cursor < 0 ? '' : `Az ${azimuth}° / El ${elevation}° · ${t('mapLevel' + mask[cursor])} · `
    dialog.querySelector('.solar-cell-status').textContent = text + count + '/' + CELLS + ' · ' + t('mapGridSize')
    const range = dialog.querySelector('#map-range')
    const label = solarRangeLabel(settings)
    range.hidden = !label
    range.textContent = label ? t(model.enabled ? 'mapInactiveRange' : 'mapConfiguredRange') + ' · ' + label : ''
    range.classList.toggle('inactive',model.enabled)
    const legend = dialog.querySelector('.solar-legend')
    legend.hidden = !paths.length
    const locationHint = dialog.querySelector('#map-location-hint')
    locationHint.hidden = Boolean(paths.length)
    locationHint.textContent = t('mapNoLocation')
    updateSunStatus()
  }

  function requestDraw() {
    if (frame) return
    frame = requestAnimationFrame(() => {
      frame = undefined
      if (dialog.open) draw()
    })
  }

  function syncImage() {
    const win = active()
    if (currentImage === win?.image) {
      if (win?.projection === 'panorama' && sourceImage && !projection) projection = polarPanorama(sourceImage)
      return
    }
    currentImage = win?.image
    sourceImage = undefined
    projection = undefined
    const expected = currentImage
    if (!expected) return
    const image = new Image()
    image.src = expected
    void image.decode().then(() => {
      if (!dialog.open || currentImage !== expected) return
      sourceImage = image
      requestDraw()
    }).catch(() => {
      if (dialog.open && currentImage === expected) {
        issue = 'mapInvalidImage'
        updateStatus()
      }
    })
  }

  function draw() {
    syncImage()
    const win = active()
    const g = polar().getContext('2d')
    const mask = combined ? combineWindows(model.windows) : win?.mask ?? EMPTY_MASK
    g.clearRect(0,0,SIZE,SIZE)
    sky(g)
    sourcePhoto(g,win,sourceImage,projection)
    drawMask(g,mask)
    g.strokeStyle = sourceImage ? '#ffffff45' : '#b0dad65c'
    g.lineWidth = .65
    g.beginPath()
    for (let band = 1; band < BANDS; band++) {
      const radius = RADIUS * band / BANDS
      g.moveTo(CENTER + radius,CENTER)
      g.arc(CENTER,CENTER,radius,0,Math.PI * 2)
    }
    for (let segment = 0; segment < SEGMENTS; segment++) {
      g.moveTo(CENTER,CENTER)
      g.lineTo(...point(segment * AZIMUTH_STEP,0))
    }
    g.stroke()
    drawRange(g,continuousSolarRange(settings),model.enabled)
    for (const path of paths) {
      const daily = path.key === 'todayPath'
      drawPath(g,daily && simulatedSun ? simulatedPath : path,daily ? 3 : 2)
    }
    if (cursor >= 0) {
      const [azimuth,elevation] = decode(cursor)
      g.strokeStyle = '#fff'
      g.lineWidth = 2
      g.stroke(annularSector(azimuth,AZIMUTH_STEP,elevation,elevation + ELEVATION_STEP))
    }
    g.restore()
    drawCompass(g,getComputedStyle(dialog).color)
    drawSun(g,displayedSun())
  }

  function coordinates(event) {
    const rect = polar().getBoundingClientRect()
    return [(event.clientX - rect.left) * SIZE / rect.width,(event.clientY - rect.top) * SIZE / rect.height]
  }

  function angleAt(x,y) {
    return normalizeAzimuth(Math.atan2(x - CENTER,CENTER - y) / RAD)
  }

  function cellAt(x,y) {
    return solarCell(angleAt(x,y),90 * (1 - Math.hypot(x - CENTER,y - CENTER) / RADIUS))
  }

  function paint(cell) {
    if (cell < 0 || !active() || combined || !edit) return
    const mask = active().mask
    active().mask = mask.slice(0,cell) + brush + mask.slice(cell + 1)
  }

  function remember() {
    undo.push(active().mask)
    if (undo.length > 30) undo.shift()
  }

  dialog.addEventListener('pointerdown',event => {
    if (event.target !== polar() || event.button !== 0 || !edit || !active()) return
    const coords = coordinates(event)
    cursor = cellAt(...coords)
    if (cursor < 0) return
    if (calibrate && Math.hypot(coords[0] - CENTER,coords[1] - CENTER) < 12) return
    if (calibrate) {
      active().rotation = normalizeAzimuth(active().rotation + reference - angleAt(...coords))
      calibrate = false
      render()
      dialog.querySelector('[data-map="calibrate"]').focus()
    } else if (!combined) {
      event.target.setPointerCapture(event.pointerId)
      remember()
      stroke = {id:event.pointerId,coords}
      paint(cursor)
      updateStatus()
      requestDraw()
    }
  })

  dialog.addEventListener('pointermove',event => {
    if (event.target !== polar()) return
    const next = coordinates(event)
    cursor = cellAt(...next)
    if (stroke?.id === event.pointerId) {
      const [x,y] = stroke.coords
      const steps = Math.max(1,Math.ceil(Math.hypot(next[0] - x,next[1] - y) / 2))
      for (let i = 1; i <= steps; i++) paint(cellAt(x + (next[0] - x) * i / steps,y + (next[1] - y) * i / steps))
      stroke.coords = next
    }
    updateStatus()
    requestDraw()
  })

  for (const event of ['pointerup','pointercancel','lostpointercapture']) {
    dialog.addEventListener(event,() => {stroke = undefined})
  }

  dialog.addEventListener('keydown',event => {
    if (event.target !== polar()) return
    const keys = ['ArrowLeft','ArrowRight','ArrowUp','ArrowDown',' ']
    if (!keys.includes(event.key)) return
    event.preventDefault()
    if (cursor < 0) cursor = 0
    const segment = cursor % SEGMENTS
    const band = Math.floor(cursor / SEGMENTS)
    if (event.key === 'ArrowLeft') cursor = band * SEGMENTS + (segment + SEGMENTS - 1) % SEGMENTS
    if (event.key === 'ArrowRight') cursor = band * SEGMENTS + (segment + 1) % SEGMENTS
    if (event.key === 'ArrowUp') cursor = Math.min(BANDS - 1,band + 1) * SEGMENTS + segment
    if (event.key === 'ArrowDown') cursor = Math.max(0,band - 1) * SEGMENTS + segment
    if (event.key === ' ' && edit && active() && !combined) {remember(); paint(cursor)}
    updateStatus()
    requestDraw()
  })

  dialog.addEventListener('input',event => {
    const {id,checked,value} = event.target
    const win = active()
    if (id === 'map-sim-azimuth') manualAngles.azimuth = value
    if (id === 'map-sim-elevation') manualAngles.elevation = value
    if (id === 'map-simulation-time') {
      manualSun = undefined
      simulationIssue = ''
      simulationTime = value
      updateSimulation()
    }
    if (id === 'map-name' && win) {
      win.name = value
      dialog.querySelector('#map-window').selectedOptions[0].textContent = value || t('mapWindow')
    }
    if (id === 'map-rotation' && win) win.rotation = Number(value)
    if (id.startsWith('map-crop-') && win) win.crop[id.slice(9)] = Number(value)
    if (id === 'map-enabled') model.enabled = checked
    if (id === 'map-brush') brush = Number(value)
    if (id === 'map-direction') reference = Number(value)
    if (id === 'map-combined') {combined = checked; calibrate = false}
    updateStatus()
    requestDraw()
  })

  dialog.addEventListener('change',async event => {
    const {id,value,files} = event.target
    if (id === 'map-window') {
      index = Number(value)
      undo = []
      calibrate = false
      issue = ''
      render()
      dialog.querySelector('#map-window').focus()
    }
    if (id === 'map-projection' && active()) {
      active().projection = value
      render()
      dialog.querySelector('#map-projection').focus()
    }
    if (id !== 'map-image' || !files?.length) return
    const selected = active()
    const [file] = files
    loading = true
    issue = ''
    render()
    try {
      const image = await prepareImage(file)
      if (dialog.open && model.windows.includes(selected)) Object.assign(selected,image)
    } catch {
      if (dialog.open && model.windows.includes(selected)) issue = 'mapInvalidImage'
    } finally {
      if (dialog.open && model.windows.includes(selected)) {
        loading = false
        render()
      }
    }
  })

  dialog.addEventListener('click',event => {
    const target = event.target.closest('[data-map]')
    if (!target) return
    const {map:action} = target.dataset
    const win = active()
    if (action === 'close') return dialog.close()
    if (action === 'live' || action === 'date' || action === 'position') {
      simulationIssue = ''
      if (action === 'position') {
        const azimuth = Number(manualAngles.azimuth), elevation = Number(manualAngles.elevation)
        if (!manualAngles.azimuth || !manualAngles.elevation ||
            !(azimuth >= 0 && azimuth <= 360 && elevation >= -90 && elevation <= 90)) {
          simulationIssue = 'mapInvalidAngles'
        } else {
          manualSun = {azimuth:normalizeAzimuth(azimuth),elevation}
          simulationTime = ''
        }
      } else {
        manualSun = undefined
        const input = dialog.querySelector('#map-simulation-time')
        simulationTime = action === 'date' ? input.value : ''
        if (action === 'date' && !simulationTime) simulationIssue = 'mapInvalidTime'
        if (action === 'live' && input) input.value = localSolarTime(Date.now(),environment.timeZone)
      }
      updateSimulation()
      updateSunStatus()
      requestDraw()
      if (action === 'live') dialog.querySelector('#map-sim-azimuth').focus()
      return
    }
    if (!edit) return
    issue = ''
    if (action === 'add') {
      model.windows.push(newWindow(t('mapWindow') + ' ' + (model.windows.length + 1)))
      index = model.windows.length - 1
      combined = false
      undo = []
    } else if (action === 'remove' && win) {
      if (!confirm(t('mapConfirmRemove'))) return
      model.windows.splice(index,1)
      index = Math.max(0,index - 1)
      undo = []
    } else if (action === 'removeImage' && win) {
      delete win.image
    } else if (action === 'calibrate' && win) {
      calibrate = !calibrate
    } else if (action === 'clear' && win && !combined) {
      remember()
      win.mask = EMPTY_MASK
    } else if (action === 'undo' && win && undo.length) {
      win.mask = undo.pop()
    } else if (action === 'apply') {
      if (model.windows.some(window => !window.name.trim())) issue = 'mapMissingName'
      else if (model.enabled && !model.windows.some(window => /[1-3]/.test(window.mask))) issue = 'mapEmptyActive'
      else {
        apply(model)
        return dialog.close()
      }
    }
    render()
    if (action === 'add') dialog.querySelector('#map-name')?.select()
    else dialog.querySelector(`[data-map="${action}"]`)?.focus()
  })

  dialog.addEventListener('close',() => {
    currentImage = undefined
    sourceImage = undefined
    projection = undefined
    stroke = undefined
  })

  function update(next) {
    environment = next
    paths = pathsFor(environment)
    updateSimulation()
    if (dialog.open) {
      updateStatus()
      requestDraw()
    }
  }

  return {
    open({name,map,range,onApply,environment}) {
      model = structuredClone(map ?? {enabled:false,windows:onApply ? [newWindow(t('mapWindow') + ' 1')] : []})
      edit = Boolean(onApply)
      apply = onApply
      zone = name
      settings = range
      index = Math.max(0,model.windows.findIndex(window => window.image))
      combined = !edit
      calibrate = false
      issue = ''
      cursor = -1
      loading = false
      undo = []
      simulationTime = ''
      manualSun = undefined
      manualAngles = {azimuth:'0',elevation:'0'}
      simulationIssue = ''
      update(environment)
      render()
      dialog.showModal()
      requestDraw()
    },
    update,
  }
}
