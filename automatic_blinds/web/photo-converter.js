import {cameraFrame,convertSky,legacyElevation,skyRay,sourceProjection,validateElevation} from './photo-projection.js'
import {MAX_IMAGE_LENGTH} from './solar-grid.js'

const SIZE = 580
const PROFILE_KEY = 'automatic-blinds-camera-profiles'
const defaults = {format:'fisheye',lens:'equidistant',fov:180,centerX:.5,centerY:.5,diameter:1,
  tilt:0,roll:0,azimuth:0,mirrored:false,exposure:0,contrast:0,guides:true}
const profileFields = ['format','lens','fov','centerX','centerY','diameter','elevation','radial']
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

function paintGuides(ctx,grid) {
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
  for (const [label,az] of directions) {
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
  let source, filename = '', request = 0, pending, clean, coverage = 0
  let settings = {...defaults}, storedCalibration = emptyCalibration, issue = '', pick = 'reference'
  let profiles = loadProfiles(), chosen = '', profileName = ''
  let language, zones = [], zonesKey, zoneId = '', windowIndex = '-1'
  let flash = ''

  const option = (value,label,selected) => `<option value="${escape(value)}" ${selected ? 'selected' : ''}>${escape(label)}</option>`
  const field = (label,content) => `<label class="editor-field">${escape(t(label))}${content}</label>`
  const button = (action,label,symbol) => `<button type="button" data-photo="${action}">${icon(symbol)}${escape(t(label))}</button>`
  const photos = () => zones.find(zone => String(zone.id) === zoneId)?.solarMap?.windows ?? []
  const slider = (key,label,min,max,step = 1) => field(label,
    `<span class="photo-slider"><input data-setting="${key}" type="range" min="${min}" max="${max}" step="${step}" value="${settings[key]}"><output data-value="${key}">${settings[key]}</output></span>`)
  const select = (key,label,options) => field(label,`<select data-setting="${key}">${options.map(([value,name]) =>
    option(value,t(name),String(settings[key]) === String(value))).join('')}</select>`)
  const toggle = (key,label) => `<label class="editor-check"><input type="checkbox" data-setting="${key}" ${settings[key] ? 'checked' : ''}>${escape(t(label))}</label>`

  function render() {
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
      <div class="photo-canvases" ${source ? '' : 'hidden'}>
        <article class="photo-view"><h3>${escape(t('photoSource'))}</h3>
          <div class="photo-canvas-wrap"><canvas id="photo-source" width="${SIZE}" height="${SIZE}" aria-label="${escape(t('photoSource'))}"></canvas></div>
          <div class="photo-picks" role="group" aria-label="${escape(t('photoMark'))}">
            ${[['reference','photoMarkBearing','compass'],['zenith','photoMarkZenith','sun'],['horizon','photoMarkHorizon','overview'],
               ...(settings.format === 'fisheye' ? [['center','photoMarkCenter','compass'],['edge','photoMarkEdge','overview']] : [])]
              .map(([value,label,symbol]) => `<button type="button" data-photo="pick-${value}" aria-pressed="${pick === value}">
                ${icon(symbol)}${escape(t(label))}</button>`).join('')}
          </div>
          <p class="muted" id="photo-hint"></p>
        </article>
        <article class="photo-view"><h3>${escape(t('photoResult'))}</h3>
          <div class="photo-canvas-wrap"><canvas id="photo-output" width="${SIZE}" height="${SIZE}" aria-label="${escape(t('photoResult'))}"></canvas></div>
          <p class="muted" id="photo-coverage"></p>
          ${toggle('guides','photoGuides')}
        </article>
      </div>
      <p class="notice" id="photo-issue" role="status" hidden></p>
      <div class="photo-controls" ${source ? '' : 'hidden'}>
        <section>
          <h3>${escape(t('photoGeometry'))}</h3>
          <div class="editor-grid">
            ${select('format','mapProjection',[['fisheye','photoFisheye'],['panorama','mapPanorama']])}
            ${field('photoBearing',`<input data-setting="azimuth" type="number" min="0" max="359.99" step=".01" list="photo-bearings" value="${settings.azimuth}">
              <datalist id="photo-bearings">${directions.map(([label,value]) => option(value,label,false)).join('')}</datalist>`)}
            ${toggle('mirrored','photoMirror')}
          </div>
          <div class="editor-grid" ${settings.format === 'fisheye' ? '' : 'hidden'}>
            ${select('lens','photoLens',[['equidistant','photoEquidistant'],['equisolid','photoEquisolid'],['stereographic','photoStereographic']])}
            ${slider('fov','photoFov',100,260)}
            ${slider('diameter','photoDiameter',.1,1.3,.005)}
            ${slider('centerX','mapCropX',0,1,.005)}
            ${slider('centerY','mapCropY',0,1,.005)}
            ${slider('tilt','photoTilt',0,180)}
            ${slider('roll','photoRoll',-180,180)}
          </div>
          <div class="actions">${button('flip','photoTurn','history')}${button('clear-level','photoClearLevel','close')}</div>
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
        <p class="muted">${escape(t('photoTableHint'))}</p>
        ${field('photoCorrection',`<textarea id="photo-calibration" rows="8" spellcheck="false">${escape(storedCalibration)}</textarea>`)}
        <div class="actions">${button('legacy','photoLegacy','download')}${button('save-profile','photoSaveProfile','save')}${button('reset-calibration','photoResetCorrection','close')}</div>
      </details>
      <p class="muted" id="photo-flash" role="status" hidden></p>
    </section>`
    if (focus) root.querySelector(`[data-setting="${focus}"]`)?.focus({preventScroll:true})
    refreshStatus()
    queueDraw()
  }

  function refreshStatus() {
    const hint = root.querySelector('#photo-hint')
    if (!hint) return
    hint.textContent = t({
      reference:settings.reference ? 'photoBearingSet' : 'photoPickBearing',
      horizon:settings.horizon?.length === 1 ? 'photoPickHorizonSecond' : 'photoPickHorizonFirst',
      zenith:'photoPickZenith',center:'photoPickCenter',edge:'photoPickEdge',
    }[pick])
    const message = root.querySelector('#photo-issue')
    message.hidden = !issue
    message.textContent = issue ? t(issue) : ''
    const notice = root.querySelector('#photo-flash')
    notice.hidden = !flash
    notice.textContent = flash ? t(flash) : ''
    root.querySelector('#photo-coverage').textContent = source && clean ?
      t('photoCoverage').replace('{percent}',Math.round(coverage * 100)) : ''
    root.querySelector('[data-photo="apply"]').disabled = !source || !clean || !settings.reference || !zoneId || Boolean(issue)
    root.querySelector('[data-photo="export"]').disabled = !source || !clean || !settings.reference || Boolean(issue)
  }

  function sourceBox() {
    const scale = SIZE / Math.max(source.width,source.height)
    return {x:(SIZE-source.width*scale)/2,y:(SIZE-source.height*scale)/2,w:source.width*scale,h:source.height*scale}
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
    const marks = [...(settings.horizon ?? []),settings.zenith,settings.reference].filter(Boolean)
    g.lineWidth = 2
    for (const mark of marks) {
      g.fillStyle = mark === settings.reference ? '#72e4ab' : '#f8db6b'
      g.strokeStyle = '#152323'
      g.beginPath()
      g.arc(box.x + mark.x * box.w,box.y + mark.y * box.h,6,0,2*Math.PI)
      g.fill()
      g.stroke()
    }
  }

  function draw() {
    if (!source || root.hidden) return
    clean = undefined
    try {
      const model = {...settings,...calibration(storedCalibration)}
      const projection = sourceProjection(source.width,source.height,model)
      const frame = cameraFrame(projection,source.width,source.height,model)
      if (settings.reference) {
        const ray = projection.ray(settings.reference.x*source.width,settings.reference.y*source.height)
        if (!ray || Math.abs(ray.reduce((sum,n,i) => sum + n*frame.up[i],0)) > .995) throw Error('photoInvalidBearing')
      }
      const result = convertSky(source,SIZE,model)
      coverage = result.coverage
      clean = canvas(SIZE)
      clean.getContext('2d').putImageData(new ImageData(result.data,SIZE,SIZE),0,0)
      drawSource(projection,frame)
      const ctx = root.querySelector('#photo-output').getContext('2d')
      ctx.clearRect(0,0,SIZE,SIZE)
      ctx.drawImage(clean,0,0)
      paintGuides(ctx,settings.guides)
      if (['photoBadTable','photoBadRadial','photoInvalidBearing','photoInvalidLevel'].includes(issue)) issue = ''
    } catch (error) {
      issue = error.message
      drawSource()
      root.querySelector('#photo-output').getContext('2d').clearRect(0,0,SIZE,SIZE)
    }
    refreshStatus()
  }

  function queueDraw() {
    if (pending) return
    pending = requestAnimationFrame(() => {pending = undefined; draw()})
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
      filename = file.name
      issue = ''
      flash = ''
      const previous = {...settings}
      settings = {...defaults,...(chosen ? Object.fromEntries(profileFields.filter(key => key in previous).map(key => [key,previous[key]])) : {})}
      if (!chosen) settings.format = Math.abs(image.naturalWidth/image.naturalHeight-2) < .07 ? 'panorama' : 'fisheye'
      pick = 'reference'
      render()
    } catch {
      if (generation === request) {issue = 'mapInvalidImage';refreshStatus()}
    } finally {URL.revokeObjectURL(url)}
  }

  function clickSource(event) {
    const rect = event.target.getBoundingClientRect()
    const box = sourceBox()
    const x = ((event.clientX - rect.left)*SIZE/rect.width - box.x)/box.w
    const y = ((event.clientY - rect.top)*SIZE/rect.height - box.y)/box.h
    if (x < 0 || x > 1 || y < 0 || y > 1) return
    if (pick === 'center') {
      settings.centerX = x
      settings.centerY = y
      pick = 'edge'
      render()
      return
    }
    if (pick === 'edge') {
      const diameter = 2*Math.hypot((x-settings.centerX)*source.width,(y-settings.centerY)*source.height)/Math.min(source.width,source.height)
      settings.diameter = Math.min(1.3,Math.max(.1,diameter))
      pick = 'reference'
      render()
      return
    }
    const point = {x,y}
    try {
      const model = {...settings,...calibration(storedCalibration)}
      const projection = sourceProjection(source.width,source.height,model)
      if (!projection.ray(x*source.width,y*source.height)) throw Error('photoOutsideLens')
      if (pick === 'horizon') {
        delete settings.zenith
        settings.horizon = settings.horizon?.length === 1 ? [...settings.horizon,point] : [point]
      } else {
        settings[pick] = point
        if (pick === 'zenith') delete settings.horizon
      }
      issue = ''
      refreshStatus()
      queueDraw()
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

  root.addEventListener('input',event => {
    const input = event.target
    const key = input.dataset.setting
    if (input.id === 'photo-calibration') {storedCalibration = input.value;queueDraw();return}
    if (input.id === 'photo-profile-name') {profileName = input.value;return}
    if (!key || key === 'format') return
    if (input.type === 'number' && !input.validity.valid) return
    settings[key] = input.type === 'checkbox' ? input.checked :
      ['range','number'].includes(input.type) ? Number(input.value) : input.value
    if (key === 'tilt' || key === 'roll') {delete settings.zenith;delete settings.horizon}
    const value = root.querySelector(`[data-value="${key}"]`)
    if (value) value.textContent = settings[key]
    queueDraw()
  })

  root.addEventListener('change',event => {
    const input = event.target
    if (input.id === 'photo-file') {
      const [file] = input.files
      input.value = ''
      void load(file)
    } else if (input.id === 'photo-zone') {
      zoneId = input.value;windowIndex = '-1';render()
    } else if (input.id === 'photo-window') {
      windowIndex = input.value
    } else if (input.dataset.setting === 'format') {
      settings.format = input.value;render()
    } else if (input.id === 'photo-profile') {
      chosen = input.value
      const profile = profiles.find(item => item.name === chosen)
      if (profile) {
        for (const key of profileFields.filter(key => key !== 'radial' && key !== 'elevation')) settings[key] = profile.settings[key]
        storedCalibration = formatCalibration(profile.settings.elevation,profile.settings.radial)
        profileName = profile.name
      }
      render()
    }
  })

  root.addEventListener('click',event => {
    if (event.target.id === 'photo-source') return clickSource(event)
    const action = event.target.closest('[data-photo]')?.dataset.photo
    if (!action) return
    flash = ''
    if (action === 'choose') return root.querySelector('#photo-file').click()
    if (action === 'export' || action === 'apply') {
      draw()
      if (!clean || !settings.reference || issue) return
      return action === 'export' ? exportPNG() : apply()
    }
    if (action.startsWith('pick-')) {
      pick = action.slice(5)
      render()
      root.querySelector(`[data-photo="${action}"]`).focus({preventScroll:true})
      return
    }
    if (action === 'flip') {
      settings.roll = ((settings.roll + 360) % 360) - 180
      delete settings.zenith
      delete settings.horizon
    } else if (action === 'clear-level') {
      delete settings.zenith
      delete settings.horizon
    } else if (action === 'legacy') {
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
        const entry = {name,settings:Object.fromEntries(profileFields.map(key => [key,model[key]]))}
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
    show(nextLanguage,nextZones) {
      const key = JSON.stringify(nextZones.map(zone => [zone.id,zone.name,zone.solarMap?.windows.map(window => window.name)]))
      const changed = root.hidden || language !== nextLanguage || zonesKey !== key
      root.hidden = false
      language = nextLanguage
      zones = nextZones
      zonesKey = key
      if (changed) render()
    },
    hide() {root.hidden = true},
  }
}
