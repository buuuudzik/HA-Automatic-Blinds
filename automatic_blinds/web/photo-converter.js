import {cameraBearing,cleanSkySections,convertSky,domeBearing,domePoint,legacyElevation,renderDome,skyRay,skySource,
  sourceProjection,turnCameraQuarter,validateElevation} from './photo-projection.js'
import {currentSun,PATH_COLORS,pathsFor,sunPosition} from './sun-paths.js'
import {drawSunFlare} from './sun-marker.js'
import {MAX_IMAGE_LENGTH} from './solar-grid.js'

const SIZE = 580
const VIEW_SIZE = 380
const limit = (value,min,max) => Math.min(max,Math.max(min,value))
const azimuth360 = value => (value % 360 + 360) % 360
const PROFILE_KEY = 'automatic-blinds-camera-profiles'
const defaults = {format:'fisheye',lens:'equidistant',fov:180,centerX:.5,centerY:.5,diameter:1,
  tilt:0,tiltDirection:0,roll:0,azimuth:0,mirrored:false,exposure:0,contrast:0,guides:true}
const profileFields = ['format','lens','fov','centerX','centerY','diameter','elevation','radial']
const cropFields = ['left','top','diameter']
const poseFields = ['tilt','tiltDirection']
const canvas = (width,height = width) => Object.assign(document.createElement('canvas'),{width,height})
const formatCalibration = (elevation = [],radial = [0,0,0,0]) =>
  '{\n  "elevation": [' + (elevation.length ? '\n' + elevation.map(point => '    ' + JSON.stringify(point)).join(',\n') + '\n  ' : '') +
  '],\n  "radial": ' + JSON.stringify(radial) + '\n}'
const emptyCalibration = formatCalibration()
const directions = [['N',0],['E',90],['S',180],['W',270]]

function calibration(value) {
  let parsed
  try {parsed = value.trim() ? JSON.parse(value) : []} catch {throw Error('photoBadTable')}
  if (!parsed || typeof parsed !== 'object') throw Error('photoBadTable')
  const elevation = Array.isArray(parsed) ? parsed : parsed.elevation ?? []
  const radial = Array.isArray(parsed) ? [0,0,0,0] : parsed.radial ?? [0,0,0,0]
  validateElevation(elevation)
  if (!Array.isArray(radial) || radial.length !== 4 || !radial.every(Number.isFinite)) throw Error('photoBadRadial')
  return {elevation,radial}
}

function loadProfiles() {
  try {
    const value = JSON.parse(localStorage.getItem(PROFILE_KEY) ?? '[]')
    return Array.isArray(value) ? value.filter(entry => typeof entry.name === 'string' && entry.settings) : []
  } catch {return []}
}

function exportName(source) {
  return (source.replace(/\.[^.]+$/, '').trim() || 'solar-photo') + '-NESW.png'
}

function paintGuides(ctx,grid,showDirections = true) {
  const radius = ctx.canvas.width / 2
  ctx.save()
  ctx.translate(radius,radius)
  if (grid) {
    ctx.strokeStyle = '#ffffff73'
    ctx.lineWidth = 1
    for (const fraction of [1/3,2/3]) {
      ctx.beginPath()
      ctx.arc(0,0,radius*fraction,0,2*Math.PI)
      ctx.stroke()
    }
    ctx.beginPath()
    ctx.moveTo(-radius,0)
    ctx.lineTo(radius,0)
    ctx.moveTo(0,-radius)
    ctx.lineTo(0,radius)
    ctx.stroke()
  }
  ctx.font = 'bold ' + Math.round(radius / 12) + 'px system-ui'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  for (const [label,az] of showDirections ? directions : []) {
    const x = Math.sin(az*Math.PI/180) * (radius-18)
    const y = -Math.cos(az*Math.PI/180) * (radius-18)
    ctx.beginPath()
    ctx.fillStyle = '#142322d9'
    ctx.arc(x,y,15,0,2*Math.PI)
    ctx.fill()
    ctx.fillStyle = '#fff'
    ctx.fillText(label,x,y)
  }
  ctx.restore()
}

export function createPhotoConverter(root,{t,escape,icon,applyPhoto}) {
  let original, crop, appliedCrop, cropDrag, cropFree = false
  let bearingValid = false, paths = [], showPaths = true
  let showSun = true, liveSun, markerSun, fromCapture = false
  let source, filename = '', request = 0, pending, clean, coverage = 0
  let settings = {...defaults}, storedCalibration = emptyCalibration, issue = '', pickingNorth = false
  let profiles = loadProfiles(), chosen = '', profileName = ''
  let language, zones = [], zonesKey, zoneId = '', windowIndex = '-1'
  let flash = '', solarResult, solarIssue = ''
  const capture = {time:'',offset:'',latitude:'',longitude:''}
  let outputMode = 'circle', sky, lookReady = false, drawViewFrame
  const viewMoves = {left:[-5,0],right:[5,0],up:[0,5],down:[0,-5]}
  const zenithView = {yaw:180,pitch:90,fov:180}
  let look = {...zenithView}, viewerPick = '', drag
  const defaultOrbit = {yaw:30,elevation:22}
  let orbit = {...defaultOrbit}, orbitDrag
  let measuredAzimuth = ''
  const sectionDefaults = {start:'0',end:'90',low:'0',high:'90'}
  let sections = [], sectionDraft = {...sectionDefaults}, sectionError = ''

  const option = (value,label,selected) => `<option value="${escape(value)}" ${selected ? 'selected' : ''}>${escape(label)}</option>`
  const field = (label,content) => `<label class="editor-field">${escape(t(label))}${content}</label>`
  const button = (action,label,symbol) => `<button type="button" data-photo="${action}">${icon(symbol)}${escape(t(label))}</button>`
  const selectedProfile = () => profiles.find(profile => profile.name === chosen)
  const hasSavedCrop = profile => cropFields.every(key => Number.isFinite(profile?.crop?.[key])) && profile.crop.diameter > 0
  const hasSavedPose = profile => poseFields.every(key => Number.isFinite(profile?.pose?.[key]))
  const photos = () => zones.find(zone => String(zone.id) === zoneId)?.solarMap?.windows ?? []
  const sliderValue = key => Number(Number(settings[key]).toFixed(2))
  const slider = (key,label,min,max,step = 1) => field(label,
    `<span class="photo-slider"><input data-setting="${key}" type="range" min="${min}" max="${max}" step="${step}" value="${settings[key]}"><output data-value="${key}">${sliderValue(key)}</output></span>`)
  const select = (key,label,options) => field(label,`<select data-setting="${key}">${options.map(([value,name]) =>
    option(value,t(name),String(settings[key]) === String(value))).join('')}</select>`)
  const toggle = (key,label) => `<label class="editor-check"><input type="checkbox" data-setting="${key}" ${settings[key] ? 'checked' : ''}>${escape(t(label))}</label>`

  const captureInput = (key,type,attributes) =>
    `<input data-capture="${key}" type="${type}" ${attributes} value="${escape(capture[key])}">`

  function render() {
    const profile = selectedProfile()
    const canApplyProfile = source && !crop && settings.format === 'fisheye'
    const cleanupOpen = root.querySelector('#photo-cleanup')?.open
    const bearingOpen = root.querySelector('#photo-measured-bearing')?.open
    const poseOpen = root.querySelector('#photo-camera-pose')?.open
    const solarOpen = root.querySelector('#photo-sun-calibration')?.open
    const focus = root.contains(document.activeElement) ? document.activeElement?.dataset.setting : undefined
    const details = root.querySelector('#photo-calibration-details')?.open
    if (!zones.some(zone => String(zone.id) === zoneId)) {zoneId = String(zones[0]?.id ?? '');windowIndex = '-1'}
    if (Number(windowIndex) >= photos().length) windowIndex = '-1'
    root.innerHTML = `<section class="panel photo-panel">
      <div class="zone-head"><h2>${icon('compass')}${escape(t('photoConverter'))}</h2></div>
      <div class="backup-drop photo-drop" data-disabled="false">
        ${button('choose','photoChoose','upload')} <span>${escape(filename || t('photoDrop'))}</span>
        <input id="photo-file" type="file" accept="image/*" hidden>
      </div>
      ${source && Math.min(original.width,original.height) >= 16 && settings.format === 'fisheye' ? `
        <div class="photo-picks">
          ${!crop ? button('crop-open','photoCropOpen','overview') : ''}
          ${appliedCrop && !crop ? button('crop-undo','photoCropUndo','history') : ''}
        </div>` : ''}
      ${crop ? `
        <section class="photo-view">
          <h3>${escape(t('photoCropOpen'))}</h3>
          <p class="muted">${escape(t(cropFree ? 'photoCropHint' : 'photoCropLockedHint'))}</p>
          <div class="photo-canvas-wrap"><canvas id="photo-crop" width="${SIZE}" height="${SIZE}" aria-label="${escape(t('photoCropOpen'))}"></canvas></div>
          <label class="editor-check"><input id="photo-crop-free" type="checkbox" ${cropFree ? 'checked' : ''}>${escape(t('photoCropFree'))}</label>
          <div class="editor-grid">
            ${field('photoCropRadius',`<input type="range" min="8" step="1" data-crop="radius">`)}
            ${cropFree ? [['left','photoCropLeft'],['top','photoCropTop']].map(([key,label]) =>
              field(label,`<input type="range" min="0" step="1" data-crop="${key}">`)).join('') : ''}
          </div>
          <div class="photo-picks">
            ${button('crop-apply','photoCropApply','overview')}
            ${button('crop-cancel','photoCropCancel','history')}
          </div>
        </section>` : ''}
      <div class="photo-canvases" ${source && !crop ? '' : 'hidden'}>
        <article class="photo-view"><h3>${escape(t('photoSource'))}</h3>
          <div class="photo-canvas-wrap"><canvas id="photo-source" width="${SIZE}" height="${SIZE}" aria-label="${escape(t('photoSource'))}"></canvas></div>
          <div class="photo-picks">
            <button type="button" data-photo="source-mark-north" aria-pressed="${pickingNorth}">${icon('compass')}${escape(t('photoSetNorth'))}</button>
            <button type="button" data-photo="reset-north" ${settings.reference || pickingNorth || viewerPick ? '' : 'disabled'}>${icon('history')}${escape(t('photoResetNorth'))}</button>
          </div>
          <p class="muted" id="photo-hint"></p>
          ${settings.format === 'fisheye' ? `
            <details id="photo-camera-pose" ${poseOpen ? 'open' : ''}>
              <summary>${escape(t('photoCameraPose'))}</summary>
              <canvas id="photo-pose-model" width="360" height="210" tabindex="0" aria-label="${escape(t('photoCameraPose'))}" aria-describedby="photo-orbit-hint"></canvas>
              <p class="muted" id="photo-orbit-hint">${escape(t('photoOrbitHint'))}</p>
              ${button('reset-orbit','photoResetOrbit','history')}
              <p class="muted">${escape(t('photoPoseModel'))}</p>
              <div class="photo-viewer-arrows" role="group" aria-label="${escape(t('photoPoseTurns'))}">
                ${[['left','←','photoLookLeft'],['up','↑','photoLookUp'],['down','↓','photoLookDown'],['right','→','photoLookRight']]
                  .map(([direction,arrow,label]) => `<button type="button" data-photo="pose-${direction}"
                    title="${escape(t(label))} 90°" aria-label="${escape(t(label))} 90°">${arrow} 90°</button>`).join('')}
              </div>
              <p class="muted">${escape(t('photoPoseHint'))}</p>
              <div class="editor-grid">
                ${slider('tilt','photoCameraTilt',0,180,'any')}
                ${slider('tiltDirection','photoTiltDirection',0,360,'any')}
              </div>
              ${button('reset-pose','photoResetPose','history')}
            </details>` : ''}
        </article>
        <article class="photo-view">
          <div class="zone-head"><h3>${escape(t(outputMode === 'viewer' ? 'photoLookAround' : 'photoResult'))}</h3></div>
          <div class="photo-picks" role="group" aria-label="${escape(t('photoOutputView'))}">
            <button type="button" data-photo="output-circle" aria-pressed="${outputMode === 'circle'}">${icon('compass')}${escape(t('photoCircleView'))}</button>
            <button type="button" data-photo="output-viewer" aria-pressed="${outputMode === 'viewer'}">${icon('overview')}${escape(t('photoLookAround'))}</button>
          </div>
          <div class="photo-canvas-wrap" ${outputMode === 'viewer' ? 'hidden' : ''}><canvas id="photo-output" width="${SIZE}" height="${SIZE}" aria-label="${escape(t('photoResult'))}"></canvas></div>
          <div class="photo-canvas-wrap" ${outputMode === 'circle' ? 'hidden' : ''}>
            <canvas id="photo-viewer" width="${VIEW_SIZE}" height="${VIEW_SIZE}" tabindex="0"
              aria-label="${escape(t('photoLookAround'))}" aria-describedby="photo-viewer-hint"></canvas>
          </div>
          <div class="photo-sun-paths">
            <label class="editor-check"><input id="photo-show-sun" type="checkbox" ${showSun ? 'checked' : ''}>${escape(t('photoShowSun'))}</label>
            <p class="muted" id="photo-sun-marker-status"></p>
            <label class="editor-check"><input id="photo-show-sun-paths" type="checkbox" ${showPaths ? 'checked' : ''} ${paths.length ? '' : 'disabled'}>${escape(t('photoSunPaths'))}</label>
            <div class="solar-legend" id="photo-path-legend" ${showPaths && paths.length ? '' : 'hidden'}>
              ${paths.map(({key,date}) => `<span data-path-key="${key}">${escape(t(key))} <small>${escape(date)}</small></span>`).join('')}
            </div>
            <p class="muted" id="photo-path-hint"></p>
          </div>
          ${outputMode === 'viewer' ? `
            <div class="photo-picks">
              <button type="button" data-photo="viewer-mark-north" aria-pressed="${viewerPick === 'north'}">${icon('compass')}${escape(t('photoMarkNorth'))}</button>
              ${button('viewer-center-north','photoSetCenterNorth','compass')}
              ${button('viewer-reset','photoResetView','history')}
            </div>
            <div class="photo-viewer-arrows" role="group" aria-label="${escape(t('photoLookAround'))}">
              ${[['left','←','photoLookLeft'],['up','↑','photoLookUp'],['down','↓','photoLookDown'],['right','→','photoLookRight']]
                .map(([direction,arrow,label]) => `<button type="button" data-photo="viewer-${direction}"
                  aria-label="${escape(t(label))}">${arrow}</button>`).join('')}
            </div>
            <p class="muted" id="photo-viewer-hint">${escape(t({north:'photoNorthClickHint',sun:'photoSunClickHint',bearing:'photoBearingClickHint'}[viewerPick] ?? 'photoViewerHint'))}</p>
            <output class="muted" id="photo-viewer-direction"></output>
            <p class="muted" id="photo-viewer-compass"></p>
            <details id="photo-measured-bearing" ${bearingOpen || viewerPick === 'bearing' ? 'open' : ''}>
              <summary>${escape(t('photoMeasuredBearing'))}</summary>
              ${field('photoMeasuredAzimuth',`<input id="photo-measured-azimuth" type="text" inputmode="decimal" value="${escape(measuredAzimuth)}" placeholder="0–360">`)}
              <button type="button" data-photo="viewer-mark-bearing" aria-pressed="${viewerPick === 'bearing'}">${icon('compass')}${escape(t('photoMarkReference'))}</button>
            </details>
            <details id="photo-sun-calibration" ${solarOpen || viewerPick === 'sun' ? 'open' : ''}>
              <summary>${escape(t('photoSunCalibration'))}</summary>
              <div class="editor-grid">
                ${field('photoCaptureTime',captureInput('time','datetime-local','step="1"'))}
                ${field('photoCaptureOffset',captureInput('offset','text','placeholder="+01:00"'))}
                ${field('photoLatitude',captureInput('latitude','number','min="-90" max="90" step="any"'))}
                ${field('photoLongitude',captureInput('longitude','number','min="-180" max="180" step="any"'))}
              </div>
              <button type="button" data-photo="viewer-mark-sun" aria-pressed="${viewerPick === 'sun'}">${icon('sun')}${escape(t('photoMarkSun'))}</button>
              <p class="muted" id="photo-sun-status" role="status"></p>
            </details>
          ` : ''}
          <details id="photo-cleanup" ${cleanupOpen ? 'open' : ''}>
            <summary>${escape(t('photoCleanup'))}</summary>
            <p class="muted">${escape(t('photoCleanupHint'))}</p>
            <div class="photo-picks" role="group" aria-label="${escape(t('photoCleanupQuadrants'))}">
              ${['NE','SE','SW','NW'].map((label,index) => `<button type="button" data-photo="cleanup-quadrant-${index}">${label}</button>`).join('')}
            </div>
            <div class="editor-grid">
              ${[['start','photoCleanupAzStart',360],['end','photoCleanupAzEnd',360],['low','photoCleanupElMin',90],['high','photoCleanupElMax',90]]
                .map(([key,label,max]) => field(label,`<input type="number" min="0" max="${max}" step="any"
                  data-cleanup="${key}" value="${escape(sectionDraft[key])}">`)).join('')}
            </div>
            <div class="photo-picks">
              ${button('cleanup-add','photoCleanupAdd','close')}
              ${sections.length ? button('cleanup-reset','photoCleanupReset','history') : ''}
            </div>
            <p class="muted" id="photo-cleanup-error" role="status"></p>
            ${sections.length ? `<ul class="photo-cleanup-list">${sections.map(({start,end,low,high},index) =>
              `<li><span>Az ${start}°–${end}° · El ${low}°–${high}°</span>
                ${button('cleanup-restore-'+index,'photoCleanupRestore','history')}</li>`).join('')}</ul>` : ''}
          </details>
          <p class="muted" id="photo-coverage"></p>
          ${outputMode === 'circle' ? toggle('guides','photoGuides') : ''}
        </article>
      </div>
      <p class="notice" id="photo-issue" role="status" hidden></p>
      <div class="photo-controls" ${source && !crop ? '' : 'hidden'}>
        <section>
          <h3>${escape(t('photoGeometry'))}</h3>
          <div class="editor-grid">
            ${select('format','mapProjection',[['fisheye','photoFisheye'],['panorama','mapPanorama']])}
            ${toggle('mirrored','photoMirror')}
          </div>
          <div class="editor-grid" ${settings.format === 'fisheye' ? '' : 'hidden'}>
            ${select('lens','photoLens',[['equidistant','photoEquidistant'],['equisolid','photoEquisolid'],['stereographic','photoStereographic']])}
            ${slider('fov','photoFov',100,260)}
          </div>
        </section>
        <section>
          <h3>${escape(t('photoCondition'))}</h3>
          <div class="editor-grid">${slider('exposure','photoExposure',-2,2,.05)}${slider('contrast','photoContrast',-.6,1,.05)}</div>
          <section class="photo-save">
            <h3>${escape(t('photoSave'))}</h3>
            <div class="editor-grid">
              ${field('zone',`<select id="photo-zone"><option value="">${escape(t('photoChooseZone'))}</option>
                ${zones.map(zone => option(String(zone.id),zone.name,zoneId === String(zone.id))).join('')}</select>`)}
              ${field('mapWindow',`<select id="photo-window">${option('-1',t('photoNewWindow'),windowIndex === '-1')}
                ${photos().map((window,i) => option(i,window.name,windowIndex === String(i))).join('')}</select>`)}
            </div>
            <div class="actions">${button('apply','photoApply','save')}${button('export','photoExport','download')}</div>
          </section>
        </section>
      </div>
      <details class="photo-calibration" id="photo-calibration-details" ${details ? 'open' : ''}>
        <summary>${escape(t('photoProfiles'))}</summary>
        <div class="editor-grid">
          ${field('photoProfile',`<select id="photo-profile">${option('',t('photoCustom'),!chosen)}
            ${profiles.map(profile => option(profile.name,profile.name,profile.name === chosen)).join('')}</select>`)}
          ${field('photoProfileName',`<input id="photo-profile-name" maxlength="60" value="${escape(profileName)}">`)}
        </div>
        <p class="muted">${escape(t('photoProfileReuseHint'))}</p>
        <div class="actions">
          <button type="button" data-photo="apply-profile-crop" ${canApplyProfile && hasSavedCrop(profile) && Math.min(original.width,original.height) >= 16 ? '' : 'disabled'}>${icon('overview')}${escape(t('photoApplySavedCrop'))}</button>
          <button type="button" data-photo="apply-profile-pose" ${canApplyProfile && hasSavedPose(profile) ? '' : 'disabled'}>${icon('compass')}${escape(t('photoApplySavedPose'))}</button>
        </div>
        <p class="muted">${escape(t('photoTableHint'))}</p>
        ${field('photoCorrection',`<textarea id="photo-calibration" rows="8" spellcheck="false">${escape(storedCalibration)}</textarea>`)}
        <div class="actions">${button('legacy','photoLegacy','download')}${button('save-profile','photoSaveProfile','save')}${button('reset-calibration','photoResetCorrection','close')}</div>
      </details>
      <p class="muted" id="photo-flash" role="status" hidden></p>
    </section>`
    if (focus) root.querySelector(`[data-setting="${focus}"]`)?.focus({preventScroll:true})
    refreshStatus()
    if (crop) drawCrop()
    else queueDraw()
  }

  function refreshStatus() {
    const markerStatus = root.querySelector('#photo-sun-marker-status')
    if (markerStatus) {
      markerStatus.hidden = !showSun
      markerStatus.textContent = !markerSun ? t('mapSunUnavailable') :
        !bearingValid ? t('photoSunNeedsNorth') :
        `${t(fromCapture ? 'photoSunAtCapture' : 'mapLiveSun')} · Az ${markerSun.azimuth.toFixed(1)}° · El ${markerSun.elevation.toFixed(1)}°${markerSun.elevation < 0 ? ' · ' + t('mapBelowHorizon') : ''}`
    }
    const hint = root.querySelector('#photo-hint')
    if (!hint) return
    hint.textContent = t(pickingNorth ? 'photoPickNorthSource' : bearingValid ? 'photoNorthConfirmed' : 'photoNorthNeeded')
    root.querySelector('[data-photo="reset-north"]').disabled = !settings.reference && !pickingNorth && !viewerPick
    root.querySelector('#photo-source').classList.toggle('picking-north',pickingNorth)
    root.querySelector('#photo-path-legend').hidden = !showPaths || !paths.length
    root.querySelector('#photo-path-hint').textContent = !paths.length ? t('mapNoLocation') :
      showPaths && !bearingValid ? t('photoProvisionalPaths') : ''
    root.querySelector('#photo-cleanup-error').textContent = sectionError ? t(sectionError) : ''
    const message = root.querySelector('#photo-issue')
    const sunStatus = root.querySelector('#photo-sun-status')
    if (sunStatus) sunStatus.textContent = solarResult ? t('photoSunAligned')
      .replace('{az}',solarResult.azimuth.toFixed(1)).replace('{el}',solarResult.elevation.toFixed(1))
      .replace('{delta}',solarResult.delta.toFixed(1)) : solarIssue ? t(solarIssue) : ''
    message.hidden = !issue
    message.textContent = issue ? t(issue) : ''
    const notice = root.querySelector('#photo-flash')
    notice.hidden = !flash
    notice.textContent = flash ? t(flash).replace('{azimuth}',new Intl.NumberFormat(language,{maximumFractionDigits:20}).format(settings.azimuth)) : ''
    root.querySelector('#photo-coverage').textContent = source && clean ?
      t('photoCoverage').replace('{percent}',Math.round(coverage * 100)) : ''
    root.querySelector('[data-photo="apply"]').disabled = Boolean(crop) || !source || !clean || !settings.reference || !bearingValid || !zoneId || Boolean(issue)
    root.querySelector('[data-photo="export"]').disabled = Boolean(crop) || !source || !clean || !settings.reference || !bearingValid || Boolean(issue)
  }

  function sourceBox(image = source) {
    const scale = SIZE / Math.max(image.width,image.height)
    return {x:(SIZE-image.width*scale)/2,y:(SIZE-image.height*scale)/2,w:image.width*scale,h:image.height*scale,scale}
  }

  function setCrop(next) {
    const radius = limit(Math.round(next.radius),8,Math.floor(Math.min(original.width,original.height)/2))
    crop = cropFree ? {radius,x:limit(Math.round(next.x),radius,original.width-radius),
      y:limit(Math.round(next.y),radius,original.height-radius)} : {radius,x:radius,y:radius}
  }

  function drawCrop() {
    const node = root.querySelector('#photo-crop')
    if (!node) return
    const ctx = node.getContext('2d')
    const box = sourceBox(original)
    const x = box.x + crop.x * box.scale
    const y = box.y + crop.y * box.scale
    const radius = crop.radius * box.scale
    ctx.clearRect(0,0,SIZE,SIZE)
    ctx.drawImage(original.canvas,box.x,box.y,box.w,box.h)
    const circle = new Path2D()
    circle.arc(x,y,radius,0,2*Math.PI)
    const shade = new Path2D(circle)
    shade.rect(0,0,SIZE,SIZE)
    ctx.fillStyle = '#000a'
    ctx.fill(shade,'evenodd')
    ctx.strokeStyle = '#7ce4ff'
    ctx.lineWidth = 2
    ctx.stroke(circle)
    ctx.fillStyle = '#7ce4ff'
    const handles = [[x+radius,y],[x,y+radius]]
    if (cropFree) handles.push([x,y],[x-radius,y],[x,y-radius])
    for (const [hx,hy] of handles) {
      ctx.beginPath()
      ctx.arc(hx,hy,4,0,2*Math.PI)
      ctx.fill()
    }
    const left = crop.x-crop.radius, top = crop.y-crop.radius
    const values = {left,top,radius:crop.radius}
    const max = {left:original.width-2*crop.radius,top:original.height-2*crop.radius,
      radius:Math.floor(Math.min(original.width-left,original.height-top)/2)}
    for (const input of root.querySelectorAll('[data-crop]')) {
      const key = input.dataset.crop
      input.max = max[key]
      input.value = values[key]
    }
    node.classList.toggle('crop-free',cropFree)
  }

  function cropPoint(event) {
    const rect = event.target.getBoundingClientRect()
    const box = sourceBox(original)
    return {x:((event.clientX-rect.left)*SIZE/rect.width-box.x)/box.scale,
      y:((event.clientY-rect.top)*SIZE/rect.height-box.y)/box.scale}
  }

  function finishCrop(next,focus = 'crop-open') {
    const previous = appliedCrop
    const oldOrigin = previous ? [previous.x-previous.radius,previous.y-previous.radius] : [0,0]
    const newOrigin = next ? [next.x-next.radius,next.y-next.radius] : [0,0]
    const width = next ? next.radius*2 : original.width
    const height = next ? width : original.height
    const transfer = point => {
      if (!point) return
      const x = (point.x*source.width + oldOrigin[0] - newOrigin[0])/width
      const y = (point.y*source.height + oldOrigin[1] - newOrigin[1])/height
      if (!next || Math.hypot(x-.5,y-.5) < .5) return {x,y}
    }
    settings.reference = transfer(settings.reference)
    if (!settings.reference) settings.azimuth = defaults.azimuth
    if (next) {
      const cropped = canvas(width)
      const ctx = cropped.getContext('2d',{willReadFrequently:true})
      ctx.beginPath()
      ctx.arc(next.radius,next.radius,next.radius,0,2*Math.PI)
      ctx.clip()
      ctx.drawImage(original.canvas,-newOrigin[0],-newOrigin[1])
      source = ctx.getImageData(0,0,width,width)
      source.canvas = cropped
    } else source = original
    settings.centerX = next ? .5 : previous.x/original.width
    settings.centerY = next ? .5 : previous.y/original.height
    settings.diameter = next ? 1 : previous.radius*2/Math.min(original.width,original.height)
    appliedCrop = next
    crop = cropDrag = undefined
    lookReady = false
    viewerPick = ''
    solarResult = undefined
    pickingNorth = false
    issue = ''
    render()
    root.querySelector(`[data-photo="${focus}"]`)?.focus({preventScroll:true})
  }

  function captureSun() {
    const {time,offset,latitude,longitude} = capture
    const timestamp = /^[+-](?:0[0-9]|1[0-4]):[0-5][0-9]$/.test(offset.trim()) ? Date.parse(time + offset.trim()) : NaN
    const lat = Number(latitude), lon = Number(longitude)
    if (!Number.isFinite(timestamp) || !latitude.trim() || !longitude.trim() ||
        !Number.isFinite(lat) || Math.abs(lat) > 90 || !Number.isFinite(lon) || Math.abs(lon) > 180) return
    return sunPosition(lat,lon,timestamp)
  }

  function updateSunMarker() {
    const atCapture = captureSun()
    fromCapture = Boolean(atCapture)
    markerSun = atCapture ?? liveSun
  }

  function paintSunMarker(ctx,project,allowBelowHorizon = false) {
    if (!showSun || !bearingValid || !markerSun || viewerPick === 'sun') return
    const {azimuth,elevation} = markerSun
    if (elevation < 0 && !allowBelowHorizon) return
    const position = project(azimuth,Math.max(0,elevation))
    if (position) drawSunFlare(ctx,...position.slice(0,2),ctx.canvas.width < 400 ? 25 : 31,elevation < 0)
  }

  function paintSkyMarker(ctx,project,allowBelowHorizon) {
    const radius = ctx.canvas.width / 2
    paintSunMarker(ctx,(azimuth,elevation) => {
      const point = project(azimuth,elevation)
      if (point) return [radius * (1 + point[0]),radius * (1 - point[1])]
    },allowBelowHorizon)
  }

  function drawSource(projection,frame) {
    const g = root.querySelector('#photo-source').getContext('2d')
    const box = sourceBox()
    g.clearRect(0,0,SIZE,SIZE)
    g.drawImage(source.canvas,box.x,box.y,box.w,box.h)
    if (settings.format === 'fisheye') {
      g.strokeStyle = '#7ce4ff'
      g.lineWidth = 2
      g.beginPath()
      g.arc(box.x+box.w*settings.centerX,box.y+box.h*settings.centerY,Math.min(box.w,box.h)*settings.diameter/2,0,2*Math.PI)
      g.stroke()
    }
    if (projection && frame) {
      g.strokeStyle = '#ffdf76'
      g.lineWidth = 2
      g.setLineDash([5,4])
      let previous
      g.beginPath()
      for (let i = 0; i <= 144; i++) {
        const px = projection.pixel(skyRay(frame,i*Math.PI/72,0))
        const x = px?.[0] * box.w / source.width + box.x
        const y = px?.[1] * box.h / source.height + box.y
        if (!px) {previous = undefined; continue}
        if (previous !== undefined && Math.abs(x-previous) < box.w/2) g.lineTo(x,y)
        else g.moveTo(x,y)
        previous = x
      }
      g.stroke()
      g.setLineDash([])
    }
    const zenith = settings.tilt && projection?.pixel(frame.up)
    if (zenith) {
      const [x,y] = zenith
      g.fillStyle = '#7ce4ff'
      g.strokeStyle = '#152323'
      g.lineWidth = 2
      g.beginPath()
      g.arc(box.x + x*box.scale,box.y + y*box.scale,6,0,2*Math.PI)
      g.fill()
      g.stroke()
    }
    const mark = settings.reference
    if (mark) {
      g.lineWidth = 2
      g.fillStyle = '#72e4ab'
      g.strokeStyle = '#152323'
      g.beginPath()
      g.arc(box.x + mark.x * box.w,box.y + mark.y * box.h,6,0,2*Math.PI)
      g.fill()
      g.stroke()
    }
    paintSunMarker(g,(azimuth,elevation) => {
      const pixel = sky?.pixel(azimuth,elevation)
      if (pixel) return [box.x + pixel[0]*box.scale,box.y + pixel[1]*box.scale]
    })
  }

  function paintDomeCompass(ctx) {
    const radius = VIEW_SIZE / 2
    ctx.save()
    ctx.font = 'bold 15px system-ui'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    const markers = directions.map(([label,azimuth]) => ({
      label, exact:domePoint(look,azimuth,0), rim:domePoint(look,azimuth,0,true),
    }))
    const placed = []
    const color = bearingValid ? '#fff' : '#ffe09c'
    // Keep exact markers in place first, then spread coincident off-screen labels along the rim.
    for (const {label,exact,rim} of [...markers.filter(marker => marker.exact),...markers.filter(marker => !marker.exact)]) {
      const [x,y] = exact ?? rim
      const px = radius * (1+x), py = radius * (1-y)
      const inset = Math.min(1,.87 / Math.max(Math.hypot(x,y),.01))
      let labelX = radius * (1+x*inset)
      let labelY = radius * (1-y*inset) - (inset === 1 ? 17 : 0)
      if (!exact) {
        const angle = Math.atan2(y,x)
        for (const offset of [0,.17,-.17,.34,-.34,.51,-.51]) {
          labelX = radius * (1+.87*Math.cos(angle+offset))
          labelY = radius * (1-.87*Math.sin(angle+offset))
          if (placed.every(([cx,cy]) => Math.hypot(labelX-cx,labelY-cy) >= 26)) break
        }
      }
      placed.push([labelX,labelY])
      ctx.strokeStyle = color
      ctx.lineWidth = 2
      ctx.setLineDash(exact ? [] : [3,3])
      ctx.beginPath()
      ctx.moveTo(px,py)
      ctx.lineTo(labelX,labelY)
      ctx.stroke()
      ctx.beginPath()
      ctx.arc(labelX,labelY,12,0,2*Math.PI)
      ctx.fillStyle = '#142322ef'
      ctx.fill()
      ctx.stroke()
      ctx.fillStyle = color
      ctx.fillText(label,labelX,labelY)
    }
    ctx.restore()
  }

  function paintSunPaths(ctx,project) {
    if (!showPaths || !paths.length) return
    const radius = ctx.canvas.width / 2
    ctx.save()
    ctx.beginPath()
    ctx.arc(radius,radius,radius,0,2*Math.PI)
    ctx.clip()
    ctx.lineJoin = 'round'
    ctx.lineCap = 'round'
    for (const {key,points} of paths) {
      ctx.beginPath()
      let tracing = false
      for (const {azimuth,elevation} of points) {
        const point = elevation >= 0 && project(azimuth,elevation)
        if (!point) {
          tracing = false
          continue
        }
        const [x,y] = point
        if (tracing) ctx.lineTo(radius*(1+x),radius*(1-y))
        else ctx.moveTo(radius*(1+x),radius*(1-y))
        tracing = true
      }
      const width = key === 'todayPath' ? 3 : 2
      ctx.setLineDash(key === 'todayPath' ? [] : [5,4])
      ctx.strokeStyle = '#142322d9'
      ctx.lineWidth = width+2
      ctx.stroke()
      ctx.strokeStyle = PATH_COLORS[key]
      ctx.lineWidth = width
      ctx.stroke()
    }
    ctx.restore()
  }

  function drawViewer() {
    if (!sky || outputMode !== 'viewer' || root.hidden) return
    const node = root.querySelector('#photo-viewer')
    const ctx = node.getContext('2d')
    const result = renderDome(cleanSkySections(sky,sections),VIEW_SIZE,look)
    ctx.putImageData(new ImageData(result,VIEW_SIZE,VIEW_SIZE),0,0)
    paintSunPaths(ctx,(azimuth,elevation) => domePoint(look,azimuth,elevation))
    paintDomeCompass(ctx)
    paintSkyMarker(ctx,(azimuth,elevation) => domePoint(look,azimuth,elevation))
    const center = VIEW_SIZE / 2
    ctx.strokeStyle = viewerPick ? '#76efaf' : '#fff'
    ctx.lineWidth = 2
    ctx.beginPath()
    for (const [a,b] of [[-13,-5],[5,13]]) {
      ctx.moveTo(center+a,center)
      ctx.lineTo(center+b,center)
      ctx.moveTo(center,center+a)
      ctx.lineTo(center,center+b)
    }
    ctx.stroke()
    const heading = Math.round(azimuth360(look.yaw)) % 360
    const elevation = Math.round(look.pitch)
    const cardinal = directions[Math.round(heading / 90) % 4][0]
    root.querySelector('#photo-viewer-direction').textContent =
      elevation === 90 ? t('photoViewerZenith') :
        (bearingValid ? cardinal + ` · Az ${heading}° · ` : '') + `El ${elevation}°`
    root.querySelector('#photo-viewer-compass').textContent = bearingValid ? t('photoCompassLegend') :
      t('photoCompassApproximate') + ' ' + t('photoCompassLegend')
    node.classList.toggle('mark-north',Boolean(viewerPick))
    node.classList.toggle('dragging',Boolean(drag?.moved))
  }

  function queueView() {
    if (drawViewFrame) return
    drawViewFrame = requestAnimationFrame(() => {drawViewFrame = undefined; drawViewer()})
  }

  function resetView() {
    look = {...zenithView}
    lookReady = true
  }

  function markViewerBearing(x,y,mode = viewerPick) {
    if (!sky) return
    const direction = domeBearing(look,x,y)
    const [az,elevation] = direction ?? []
    const point = direction && elevation < 84.5 && sky.pixel(az,elevation)
    if (!point) {
      issue = 'photoInvalidBearing'
      refreshStatus()
      return
    }
    solarIssue = ''
    let target = 0
    if (mode === 'bearing') {
      target = parseMeasuredAzimuth()
      if (target === undefined) {
        issue = 'photoBadMeasuredAzimuth'
        refreshStatus()
        return
      }
    }
    solarResult = undefined
    if (mode === 'sun') {
      const sun = captureSun()
      if (!sun) {
        solarIssue = 'photoBadCapture'
        refreshStatus()
        return
      }
      if (sun.elevation < 0 || sun.elevation >= 84.5) {
        solarIssue = 'photoSunUnsuitable'
        refreshStatus()
        return
      }
      target = (Math.round(sun.azimuth * 100) % 36000) / 100
      solarResult = {...sun,delta:elevation - sun.elevation}
    }
    settings.reference = {x:point[0] / source.width,y:point[1] / source.height}
    settings.azimuth = target
    look.yaw = azimuth360(look.yaw + target - az)
    viewerPick = ''
    pickingNorth = false
    issue = ''
    flash = {north:'photoNorthMarked',bearing:'photoMeasuredBearingSet'}[mode] ?? ''
    render()
    root.querySelector('#photo-viewer')?.focus({preventScroll:true})
  }

  function drawPoseModel() {
    const node = root.querySelector('#photo-pose-model')
    if (!node) return
    const ctx = node.getContext('2d')
    ctx.clearRect(0,0,node.width,node.height)
    if (!sky || !node.closest('details').open) return
    const yaw = orbit.yaw*Math.PI/180
    const elevation = orbit.elevation*Math.PI/180
    const sinYaw = Math.sin(yaw), cosYaw = Math.cos(yaw)
    const sinElevation = Math.sin(elevation), cosElevation = Math.cos(elevation)
    const project = (east,north,up) => {
      const sideways = cosYaw*east-sinYaw*north
      const forward = sinYaw*east+cosYaw*north
      return [180+94*sideways,111-94*(cosElevation*up-sinElevation*forward),
        cosElevation*forward+sinElevation*up]
    }
    const position = (azimuth,elevation) => {
      const az = azimuth*Math.PI/180, el = elevation*Math.PI/180
      return project(Math.sin(az)*Math.cos(el),Math.cos(az)*Math.cos(el),Math.sin(el))
    }
    const cells = []
    const color = new Uint8ClampedArray(4)
    for (let az = 0; az < 360; az += 12) {
      for (let el = 0; el < 90; el += 9) {
        const sample = sky.pixel(az+6,el+4.5)
        if (sample) sky.sample(sample,color,0)
        cells.push({
          depth:position(az+6,el+4.5)[2],
          vertices:[position(az,el),position(az+12,el),position(az+12,el+9),position(az,el+9)],
          fill:sample ? `rgba(${color[0]},${color[1]},${color[2]},.74)` : '#203638',
          stroke:sample ? '#7ce4ff80' : '#688385',
        })
      }
    }
    for (const {vertices,fill,stroke} of cells.sort((a,b) => a.depth-b.depth)) {
      ctx.beginPath()
      vertices.forEach(([x,y],index) => index ? ctx.lineTo(x,y) : ctx.moveTo(x,y))
      ctx.closePath()
      ctx.fillStyle = fill
      ctx.fill()
      ctx.strokeStyle = stroke
      ctx.stroke()
    }
    paintSunMarker(ctx,(azimuth,elevation) => {
      const point = position(azimuth,elevation)
      if (point[2] >= 0) return point
    })
    // Project the camera's optical axis into the same world frame as the dome.
    const {east,north,up} = sky.frame
    const [x,y] = project(east[2],north[2],up[2])
    ctx.save()
    ctx.translate(180,111)
    const length = Math.hypot(x-180,y-111)
    if (length > .01) ctx.rotate(Math.atan2(y-111,x-180))
    ctx.strokeStyle = '#7ce4ff'
    ctx.lineWidth = 2
    ctx.beginPath()
    ctx.moveTo(11,0)
    ctx.lineTo(length,0)
    ctx.stroke()
    ctx.fillStyle = '#101d20'
    ctx.strokeStyle = '#d7e8e8'
    ctx.beginPath()
    ctx.roundRect(-14,-9,24,18,4)
    ctx.fill()
    ctx.stroke()
    ctx.fillStyle = '#7ce4ff'
    ctx.beginPath()
    ctx.ellipse(10,0,5,8,0,0,2*Math.PI)
    ctx.fill()
    ctx.restore()
  }

  function draw() {
    if (!source || root.hidden || crop) return
    clean = undefined
    sky = undefined
    bearingValid = false
    try {
      const model = {...settings,...calibration(storedCalibration)}
      sky = skySource(source,model)
      const {projection,frame} = sky
      if (settings.reference) {
        const ray = projection.ray(settings.reference.x*source.width,settings.reference.y*source.height)
        bearingValid = Boolean(ray) && Math.abs(ray.reduce((sum,n,i) => sum + n*frame.up[i],0)) <= .995
        if (!bearingValid) sky = skySource(source,{...model,reference:undefined,azimuth:0})
      }
      if (!lookReady && outputMode === 'viewer') resetView()
      const result = convertSky(source,SIZE,model,cleanSkySections(sky,sections))
      coverage = result.coverage
      clean = canvas(SIZE)
      clean.getContext('2d').putImageData(new ImageData(result.data,SIZE,SIZE),0,0)
      drawSource(projection,sky.frame)
      drawPoseModel()
      if (outputMode === 'circle') {
        const ctx = root.querySelector('#photo-output').getContext('2d')
        ctx.clearRect(0,0,SIZE,SIZE)
        ctx.drawImage(clean,0,0)
        paintGuides(ctx,settings.guides,bearingValid)
        const project = (azimuth,elevation) => {
          const angle = azimuth*Math.PI/180
          const radius = 1-elevation/90
          return [Math.sin(angle)*radius,Math.cos(angle)*radius]
        }
        paintSunPaths(ctx,project)
        paintSkyMarker(ctx,project,true)
      } else {
        drawViewer()
      }
      if (settings.reference && !bearingValid) issue = 'photoPoseInvalidNorth'
      else if (['photoBadTable','photoBadRadial','photoInvalidBearing','photoInvalidLevel','photoPoseInvalidNorth'].includes(issue)) issue = ''
    } catch (error) {
      issue = error.message
      sky = undefined
      drawPoseModel()
      drawSource()
      for (const id of ['#photo-output','#photo-viewer']) {
        const output = root.querySelector(id)
        output.getContext('2d').clearRect(0,0,output.width,output.height)
      }
    }
    refreshStatus()
  }

  function queueDraw() {
    if (pending) return
    pending = requestAnimationFrame(() => {pending = undefined; draw()})
  }

  function applyProfileLens(profile) {
    if (!profile) return
    const saved = profile.settings
    for (const key of ['format','lens','fov']) settings[key] = saved[key] ?? defaults[key]
    if (!appliedCrop && !Object.hasOwn(profile,'pose')) {
      for (const key of ['centerX','centerY','diameter']) settings[key] = saved[key] ?? defaults[key]
    }
    storedCalibration = formatCalibration(saved.elevation,saved.radial)
    profileName = profile.name
  }

  async function load(file) {
    if (!file) return
    const generation = ++request
    if (!file.type.startsWith('image/') || file.size > 30*1024*1024) {
      issue = 'mapInvalidImage'; refreshStatus(); return
    }
    const url = URL.createObjectURL(file)
    try {
      const image = new Image()
      image.src = url
      await image.decode()
      if (generation !== request) return
      if (image.naturalWidth * image.naturalHeight > 80_000_000) throw Error('mapInvalidImage')
      const scale = Math.min(1,1800/Math.max(image.naturalWidth,image.naturalHeight))
      const fitted = canvas(Math.max(1,Math.round(image.naturalWidth*scale)),Math.max(1,Math.round(image.naturalHeight*scale)))
      const ctx = fitted.getContext('2d',{willReadFrequently:true})
      ctx.drawImage(image,0,0,fitted.width,fitted.height)
      source = ctx.getImageData(0,0,fitted.width,fitted.height)
      source.canvas = fitted
      original = source
      crop = appliedCrop = cropDrag = undefined
      filename = file.name
      orbit = {...defaultOrbit}
      orbitDrag = undefined
      lookReady = false
      solarResult = undefined
      capture.time = ''
      updateSunMarker()
      sections = []
      sectionDraft = {...sectionDefaults}
      sectionError = ''
      measuredAzimuth = ''
      solarIssue = ''
      viewerPick = ''
      issue = ''
      flash = ''
      settings = {...defaults,format:Math.abs(image.naturalWidth/image.naturalHeight-2) < .07 ? 'panorama' : 'fisheye'}
      applyProfileLens(selectedProfile())
      pickingNorth = false
      render()
    } catch {
      if (generation === request) {issue = 'mapInvalidImage';refreshStatus()}
    } finally {URL.revokeObjectURL(url)}
  }

  function clickSource(event) {
    if (!pickingNorth) return
    const rect = event.target.getBoundingClientRect()
    const box = sourceBox()
    const x = ((event.clientX - rect.left)*SIZE/rect.width - box.x)/box.w
    const y = ((event.clientY - rect.top)*SIZE/rect.height - box.y)/box.h
    if (x < 0 || x > 1 || y < 0 || y > 1) return
    const point = {x,y}
    try {
      const model = {...settings,...calibration(storedCalibration)}
      const {projection,frame} = skySource(source,model)
      const ray = projection.ray(x*source.width,y*source.height)
      if (!ray) throw Error('photoOutsideLens')
      if (Math.abs(ray.reduce((sum,n,i) => sum + n*frame.up[i],0)) > .995) throw Error('photoInvalidBearing')
      look.yaw = azimuth360(look.yaw - cameraBearing(frame,ray)[0])
      settings.reference = point
      settings.azimuth = 0
      solarResult = undefined
      solarIssue = ''
      viewerPick = ''
      pickingNorth = false
      issue = ''
      render()
      root.querySelector('[data-photo="source-mark-north"]')?.focus({preventScroll:true})
    } catch (error) {
      issue = error.message
      refreshStatus()
    }
  }

  function exportPNG() {
    const out = canvas(SIZE)
    const ctx = out.getContext('2d')
    ctx.drawImage(clean,0,0)
    paintGuides(ctx,false)
    out.toBlob(blob => {
      if (!blob) return
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = exportName(filename)
      link.click()
      setTimeout(() => URL.revokeObjectURL(url),2000)
    },'image/png')
  }

  function apply() {
    let image
    for (const quality of [.87,.75,.6,.45]) {
      image = clean.toDataURL('image/jpeg',quality)
      if (image.length <= MAX_IMAGE_LENGTH) break
    }
    if (image.length > MAX_IMAGE_LENGTH) {issue = 'mapInvalidImage';refreshStatus();return}
    const result = applyPhoto(zoneId,Number(windowIndex),image)
    if (!result) {issue = 'photoCannotApply';refreshStatus()}
  }

  function parseMeasuredAzimuth() {
    const value = measuredAzimuth.trim()
    if (!/^(?:\d+(?:[.,]\d+)?|[.,]\d+)$/.test(value)) return
    const azimuth = Number(value.replace(',','.'))
    if (azimuth <= 360) return azimuth === 360 ? 0 : azimuth
  }

  root.addEventListener('input',event => {
    const input = event.target
    if (input.dataset.cleanup) {
      sectionDraft[input.dataset.cleanup] = input.value
      sectionError = ''
      refreshStatus()
      return
    }
    if (input.id === 'photo-measured-azimuth') {
      measuredAzimuth = input.value
      if (issue === 'photoBadMeasuredAzimuth') issue = ''
      refreshStatus()
      return
    }
    if (input.dataset.crop) {
      const value = Number(input.value)
      const key = input.dataset.crop
      if (key === 'radius') setCrop({radius:value,x:crop.x+value-crop.radius,y:crop.y+value-crop.radius})
      else setCrop({...crop,[key === 'left' ? 'x' : 'y']:value+crop.radius})
      drawCrop()
      return
    }
    if (input.dataset.capture) {
      capture[input.dataset.capture] = input.value
      updateSunMarker()
      queueDraw()
      solarIssue = ''
      solarResult = undefined
      refreshStatus()
      return
    }
    const key = input.dataset.setting
    if (input.id === 'photo-calibration') {storedCalibration = input.value;solarResult = undefined;queueDraw();return}
    if (input.id === 'photo-profile-name') {profileName = input.value;return}
    if (!key || key === 'format') return
    if (input.type === 'number' && !input.validity.valid) return
    solarResult = undefined
    settings[key] = input.type === 'checkbox' ? input.checked :
      ['range','number'].includes(input.type) ? Number(input.value) : input.value
    const value = root.querySelector(`[data-value="${key}"]`)
    if (value) value.textContent = sliderValue(key)
    queueDraw()
  })

  root.addEventListener('change',event => {
    const input = event.target
    if (input.id === 'photo-show-sun') {
      showSun = input.checked
      refreshStatus()
      queueDraw()
      return
    }
    if (input.id === 'photo-show-sun-paths') {
      showPaths = input.checked
      refreshStatus()
      queueDraw()
      return
    }
    if (input.id === 'photo-crop-free') {
      cropFree = input.checked
      setCrop(crop)
      render()
      root.querySelector('#photo-crop-free')?.focus({preventScroll:true})
    } else if (input.id === 'photo-file') {
      const [file] = input.files
      input.value = ''
      void load(file)
    } else if (input.id === 'photo-zone') {
      zoneId = input.value;windowIndex = '-1';render()
    } else if (input.id === 'photo-window') {
      windowIndex = input.value
    } else if (input.dataset.setting === 'format') {
      solarResult = undefined
      settings.format = input.value
      if (appliedCrop && settings.format !== 'fisheye') finishCrop()
      else render()
    } else if (input.id === 'photo-profile') {
      chosen = input.value
      solarResult = undefined
      applyProfileLens(selectedProfile())
      if (appliedCrop && settings.format !== 'fisheye') return finishCrop()
      render()
    }
  })

  root.addEventListener('toggle',event => {
    if (event.target.id === 'photo-camera-pose' && event.target.open) drawPoseModel()
  },true)

  function orbitModel(yaw,elevation) {
    orbit.yaw = azimuth360(orbit.yaw+yaw)
    orbit.elevation = limit(orbit.elevation+elevation,0,90)
    drawPoseModel()
  }

  root.addEventListener('pointerdown',event => {
    if (event.target.id === 'photo-pose-model' && event.button === 0 && sky) {
      orbitDrag = {id:event.pointerId,x:event.clientX,y:event.clientY}
      event.target.setPointerCapture(event.pointerId)
      event.target.classList.add('dragging')
      return
    }
    if (event.target.id === 'photo-crop' && crop && event.button === 0) {
      const point = cropPoint(event)
      const distance = Math.hypot(point.x-crop.x,point.y-crop.y)
      const tolerance = 10 / sourceBox(original).scale
      const resize = Math.abs(distance-crop.radius) <= tolerance && distance > crop.radius/2
      if (!cropFree) {
        const right = Math.hypot(point.x-crop.x-crop.radius,point.y-crop.y)
        const bottom = Math.hypot(point.x-crop.x,point.y-crop.y-crop.radius)
        if (Math.min(right,bottom) > tolerance) return
        cropDrag = {id:event.pointerId,point,initial:crop,axis:right <= bottom ? 'x' : 'y'}
        event.target.setPointerCapture(event.pointerId)
        return
      }
      if (!resize && distance > crop.radius) setCrop({...crop,...point})
      cropDrag = {id:event.pointerId,point,initial:crop,resize}
      event.target.setPointerCapture(event.pointerId)
      drawCrop()
      return
    }
    if (event.target.id !== 'photo-viewer' || event.button !== 0 || !sky) return
    drag = {id:event.pointerId,x:event.clientX,y:event.clientY,moved:false}
    event.target.setPointerCapture(event.pointerId)
  })

  root.addEventListener('pointermove',event => {
    if (orbitDrag?.id === event.pointerId) {
      const {clientX:x,clientY:y} = event
      orbitModel((orbitDrag.x-x)*.5,(y-orbitDrag.y)*.5)
      orbitDrag = {id:event.pointerId,x,y}
      return
    }
    if (cropDrag?.id === event.pointerId) {
      const cursor = cropPoint(event)
      const {initial,point,resize,axis} = cropDrag
      if (axis) {
        setCrop({...initial,radius:initial.radius+(cursor[axis]-point[axis])/2})
        drawCrop()
        return
      }
      const {x,y} = cursor
      const radius = Math.hypot(x-initial.x,y-initial.y)
      const maxRadius = Math.min(initial.x,initial.y,original.width-initial.x,original.height-initial.y)
      setCrop(resize ? {...initial,radius:Math.min(radius,maxRadius)} :
        {...initial,x:initial.x+x-point.x,y:initial.y+y-point.y})
      drawCrop()
      return
    }
    if (!drag || drag.id !== event.pointerId) return
    const dx = event.clientX - drag.x
    const dy = event.clientY - drag.y
    if (!drag.moved && Math.hypot(dx,dy) < 4) return
    const scale = Math.min(look.fov,90) / event.target.getBoundingClientRect().width
    look.yaw = azimuth360(look.yaw - dx*scale)
    look.pitch = limit(look.pitch + dy*scale,0,90)
    drag = {id:event.pointerId,x:event.clientX,y:event.clientY,moved:true}
    queueView()
  })

  function stopDrag(event) {
    if (orbitDrag?.id === event.pointerId) {
      orbitDrag = undefined
      event.target.classList.remove('dragging')
    }
    if (cropDrag?.id === event.pointerId) cropDrag = undefined
    if (!drag || drag.id !== event.pointerId) return
    const select = event.type === 'pointerup' && viewerPick && !drag.moved
    drag = undefined
    if (select) {
      const bounds = event.target.getBoundingClientRect()
      markViewerBearing((event.clientX-bounds.left)*2/bounds.width-1,1-(event.clientY-bounds.top)*2/bounds.height)
    } else queueView()
  }

  for (const event of ['pointerup','pointercancel','lostpointercapture']) root.addEventListener(event,stopDrag)
  root.addEventListener('wheel',event => {
    if (event.target.id !== 'photo-viewer' || !sky) return
    event.preventDefault()
    look.fov = limit(look.fov + Math.sign(event.deltaY)*5,35,180)
    queueView()
  },{passive:false})

  function nudge(direction) {
    const [yaw,pitch] = viewMoves[direction]
    look.yaw = azimuth360(look.yaw + yaw)
    look.pitch = limit(look.pitch + pitch,0,90)
    queueView()
  }

  root.addEventListener('keydown',event => {
    if (!sky) return
    const direction = {ArrowLeft:'left',ArrowRight:'right',ArrowUp:'up',ArrowDown:'down'}[event.key]
    if (event.target.id === 'photo-pose-model' && direction) {
      event.preventDefault()
      const [yaw,elevation] = viewMoves[direction]
      orbitModel(yaw*2,elevation*2)
      return
    }
    if (event.target.id !== 'photo-viewer') return
    if (event.key === 'Enter' && viewerPick) {
      event.preventDefault()
      markViewerBearing(0,0)
    } else if (direction) {
      event.preventDefault()
      nudge(direction)
    }
  })

  root.addEventListener('click',event => {
    if (event.target.id === 'photo-source') return clickSource(event)
    const action = event.target.closest('[data-photo]')?.dataset.photo
    if (!action) return
    flash = ''
    if (action === 'crop-open') {
      cropFree = Boolean(appliedCrop && (appliedCrop.x !== appliedCrop.radius || appliedCrop.y !== appliedCrop.radius))
      setCrop(appliedCrop ?? {x:settings.centerX*original.width,y:settings.centerY*original.height,
        radius:settings.diameter*Math.min(original.width,original.height)/2})
      render()
      root.querySelector('[data-crop="radius"]').focus({preventScroll:true})
      return
    }
    if (action === 'crop-apply') return finishCrop(crop)
    if (action === 'crop-undo') return finishCrop()
    if (action === 'crop-cancel') {
      crop = cropDrag = undefined
      render()
      root.querySelector('[data-photo="crop-open"]').focus({preventScroll:true})
      return
    }
    if (action === 'choose') return root.querySelector('#photo-file').click()
    if (action === 'output-circle' || action === 'output-viewer') {
      pickingNorth = false
      outputMode = action === 'output-viewer' ? 'viewer' : 'circle'
      viewerPick = ''
      drag = undefined
      render()
      root.querySelector(outputMode === 'viewer' ? '#photo-viewer' : '[data-photo="output-circle"]')?.focus({preventScroll:true})
      return
    }
    if (['viewer-mark-north','viewer-mark-sun','viewer-mark-bearing'].includes(action)) {
      const mode = action.slice(12)
      if (mode === 'bearing' && viewerPick !== mode && parseMeasuredAzimuth() === undefined) {
        issue = 'photoBadMeasuredAzimuth'
        refreshStatus()
        root.querySelector('#photo-measured-azimuth')?.focus()
        return
      }
      viewerPick = viewerPick === mode ? '' : mode
      pickingNorth = false
      issue = ''
      solarIssue = ''
      render()
      if (viewerPick) root.querySelector('#photo-viewer')?.focus({preventScroll:true})
      return
    }
    if (action.startsWith('viewer-') && Object.hasOwn(viewMoves,action.slice(7))) {
      return nudge(action.slice(7))
    }
    if (action === 'viewer-center-north') return markViewerBearing(0,0,'north')
    if (action === 'viewer-reset') {
      if (sky) resetView()
      queueView()
      return
    }
    if (action.startsWith('cleanup-')) {
      sectionError = ''
      if (action === 'cleanup-reset') sections = []
      else if (action.startsWith('cleanup-restore-')) {
        const index = Number(action.slice(16))
        sections = sections.filter((_,position) => index !== position)
      } else {
        const quadrant = action.startsWith('cleanup-quadrant-') ? Number(action.slice(17)) : undefined
        const range = quadrant === undefined ? Object.fromEntries(
          Object.entries(sectionDraft).map(([key,value]) => [key,value.trim() ? Number(value) : NaN])) :
          {start:quadrant*90,end:(quadrant+1)*90,low:0,high:90}
        const {start,end,low,high} = range
        if (![start,end,low,high].every(Number.isFinite) || start < 0 || start >= 360 ||
            end < 0 || end > 360 || start === end || low < 0 || high > 90 || low >= high) {
          sectionError = 'photoCleanupInvalid'
          refreshStatus()
          return
        }
        if (!sections.some(section => section.start === start && section.end === end &&
            section.low === low && section.high === high)) sections.push(range)
      }
      render()
      root.querySelector('[data-photo="cleanup-add"]')?.focus({preventScroll:true})
      return
    }
    if (action === 'export' || action === 'apply') {
      if (crop) return
      draw()
      if (!clean || !settings.reference || !bearingValid || issue) return
      return action === 'export' ? exportPNG() : apply()
    }
    if (action === 'source-mark-north' || action === 'reset-north') {
      pickingNorth = action === 'source-mark-north' && !pickingNorth
      viewerPick = ''
      issue = ''
      if (action === 'reset-north') {
        delete settings.reference
        bearingValid = false
        settings.azimuth = defaults.azimuth
        solarResult = undefined
        solarIssue = ''
        lookReady = false
      }
      render()
      root.querySelector('[data-photo="source-mark-north"]')?.focus({preventScroll:true})
      return
    }
    if (action.startsWith('pose-') && Object.hasOwn(viewMoves,action.slice(5))) {
      Object.assign(settings,turnCameraQuarter(settings.tilt,settings.tiltDirection,action.slice(5)))
      solarResult = undefined
      render()
      root.querySelector(`[data-photo="${action}"]`)?.focus({preventScroll:true})
      return
    }
    if (action === 'apply-profile-crop' || action === 'apply-profile-pose') {
      if (!source || crop || settings.format !== 'fisheye') return
      const profile = selectedProfile()
      if (action === 'apply-profile-crop') {
        if (!hasSavedCrop(profile) || Math.min(original.width,original.height) < 16) return
        const {left,top,diameter} = profile.crop
        const radius = diameter * Math.min(original.width,original.height) / 2
        cropFree = true
        setCrop({radius,x:left*original.width+radius,y:top*original.height+radius})
        flash = 'photoSavedCropApplied'
        return finishCrop(crop,action)
      }
      if (!hasSavedPose(profile)) return
      settings.tilt = limit(profile.pose.tilt,0,180)
      settings.tiltDirection = limit(profile.pose.tiltDirection,0,360)
      solarResult = undefined
      flash = 'photoSavedPoseApplied'
      render()
      root.querySelector(`[data-photo="${action}"]`)?.focus({preventScroll:true})
      return
    }
    if (action === 'reset-orbit') {
      orbit = {...defaultOrbit}
      drawPoseModel()
      return
    }
    if (action === 'reset-pose') {
      settings.tilt = defaults.tilt
      settings.tiltDirection = defaults.tiltDirection
      solarResult = undefined
      render()
      root.querySelector('[data-photo="reset-pose"]')?.focus({preventScroll:true})
      return
    }
    if (action === 'legacy' || action === 'reset-calibration') solarResult = undefined
    if (action === 'legacy') {
      storedCalibration = formatCalibration(legacyElevation)
      profileName ||= 'ABM'
    } else if (action === 'reset-calibration') {
      storedCalibration = emptyCalibration
      issue = ''
    } else if (action === 'save-profile') {
      try {
        const name = profileName.trim()
        if (!name) throw Error('photoMissingProfileName')
        const model = {...settings,...calibration(storedCalibration)}
        sourceProjection(100,100,model)
        const entry = {name,settings:Object.fromEntries(profileFields.map(key => [key,model[key]])),
          pose: settings.format === 'fisheye' ? {tilt:settings.tilt,tiltDirection:settings.tiltDirection} : null}
        if (appliedCrop) {
          const {x,y,radius} = appliedCrop
          entry.crop = {left:(x-radius)/original.width,top:(y-radius)/original.height,
            diameter:radius*2/Math.min(original.width,original.height)}
        }
        const next = [...profiles.filter(profile => profile.name !== name),entry]
        localStorage.setItem(PROFILE_KEY,JSON.stringify(next))
        profiles = next
        chosen = name
        flash = 'photoProfileSaved'
        issue = ''
      } catch (error) {issue = error.message}
    }
    render()
  })

  for (const event of ['dragover','dragleave','drop']) {
    root.addEventListener(event,e => {
      const zone = e.target.closest('.photo-drop')
      if (!zone) return
      e.preventDefault()
      zone.classList.toggle('dragging',event === 'dragover')
      if (event === 'drop') void load(e.dataTransfer.files[0])
    })
  }

  return {
    show(nextLanguage,nextZones,environment) {
      const {location} = environment
      const nextPaths = pathsFor(environment)
      const nextSun = currentSun(environment)
      const sunChanged = liveSun?.azimuth?.toFixed(1) !== nextSun?.azimuth?.toFixed(1) ||
        liveSun?.elevation?.toFixed(1) !== nextSun?.elevation?.toFixed(1)
      if (sunChanged) liveSun = nextSun
      for (const key of ['latitude','longitude']) {
        if (capture[key] === '' && Number.isFinite(location?.[key])) capture[key] = String(location[key])
      }
      const key = JSON.stringify(nextZones.map(zone => [zone.id,zone.name,zone.solarMap?.windows.map(window => window.name)]))
      const changed = root.hidden || language !== nextLanguage || zonesKey !== key || paths !== nextPaths
      root.hidden = false
      language = nextLanguage
      zones = nextZones
      zonesKey = key
      paths = nextPaths
      updateSunMarker()
      if (changed) render()
      else if (sunChanged && !fromCapture && showSun) queueDraw()
    },
    hide() {root.hidden = true},
  }
}
