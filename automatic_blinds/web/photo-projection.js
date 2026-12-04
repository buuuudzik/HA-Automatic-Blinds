const RAD = Math.PI / 180
const TAU = 2 * Math.PI
const dot = (a,b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2]
const cross = (a,b) => [a[1]*b[2] - a[2]*b[1],a[2]*b[0] - a[0]*b[2],a[0]*b[1] - a[1]*b[0]]
const unit = v => {
  const magnitude = Math.hypot(...v)
  return magnitude > 1e-8 ? v.map(n => n / magnitude) : null
}
const horizontal = (v,up) => {
  const projection = dot(v,up)
  return v.map((n,i) => n - projection * up[i])
}
const wrap = n => (n % 1 + 1) % 1
const clamp = (n,min,max) => Math.min(max,Math.max(min,n))

const lenses = {
  equidistant:[angle => angle, radius => radius],
  equisolid:[angle => 2 * Math.sin(angle / 2), radius => 2 * Math.asin(clamp(radius / 2,-1,1))],
  stereographic:[angle => 2 * Math.tan(angle / 2), radius => 2 * Math.atan(radius / 2)],
}

export const legacyElevation = [
  [0,0], [1,-0.3], [2,-0.6], [3,-1], [4,-1.3], [5,-1.7], [6,-1.9],
  [7,-2.3], [8,-2.6], [9,-3], [10,-3.2], [11,-3.2], [12,-3.3], [13,-3.4],
  [14,-3.5], [15,-3.6], [16,-3.7], [17,-3.8], [18,-3.9], [19,-4], [20,-4.1],
  [21,-4.1], [22,-4.2], [23,-4.3], [24,-4.4], [25,-4.5], [26,-4.6], [27,-4.7],
  [28,-4.8], [29,-4.9], [30,-4.9], [31,-4.9], [32,-4.9], [33,-4.9], [34,-4.8],
  [35,-4.8], [36,-5], [37,-5], [38,-5], [39,-5], [40,-5], [41,-5],
  [42,-4.9], [43,-4.8], [44,-4.7], [45,-4.6], [46,-4.6], [47,-4.5], [48,-4.5],
  [49,-4.4], [50,-4.3], [51,-4.2], [52,-4.2], [53,-4.2], [54,-4.2], [55,-4.2],
  [56,-4.1], [57,-4], [58,-3.8], [59,-3.6], [60,-3.4], [61,-3.3], [62,-3.2],
  [63,-3], [64,-2.8], [65,-2.6], [66,-2.5], [67,-2.5], [68,-2.4], [69,-2.4],
  [70,-2.3], [71,-2.3], [72,-2.2], [73,-2.1], [74,-2], [75,-1.9], [76,-1.9],
  [77,-1.8], [78,-1.7], [79,-1.6], [80,-1.5], [81,-1.5], [82,-1.4], [83,-1.4],
  [84,-1.3], [85,-1.2], [86,-1.2], [87,-1.1], [88,-1.1], [89,-1], [90,0],
]

export function validateElevation(points) {
  if (!Array.isArray(points) || points.length > 361 ||
      points.some(point => !Array.isArray(point) || point.length !== 2 ||
        !point.every(Number.isFinite) || point[0] < 0 || point[0] > 90)) throw Error('photoBadTable')
  const rows = new Map([[0,0],[90,0]])
  const seen = new Set()
  for (const [elevation,delta] of points) {
    if (seen.has(elevation) || ((elevation === 0 || elevation === 90) && delta !== 0)) throw Error('photoBadTable')
    rows.set(elevation,delta)
    seen.add(elevation)
  }
  const sorted = [...rows].sort(([a],[b]) => a-b)
  if (sorted.some(([e,d],i) => i && e+d <= sorted[i-1][0]+sorted[i-1][1])) throw Error('photoBadTable')
  return sorted
}

function elevationLookup(points) {
  const values = new Float32Array(901)
  let right = 1
  for (let i = 0; i <= 900; i++) {
    const elevation = i / 10
    while (elevation > points[right][0]) right++
    const [a,x] = points[right-1]
    const [b,y] = points[right]
    values[i] = elevation + x + (y-x)*(elevation-a)/(b-a)
  }
  return value => {
    const index = clamp(value * 10,0,900)
    const lower = Math.floor(index)
    return values[lower] + (values[Math.min(lower+1,900)] - values[lower]) * (index-lower)
  }
}

export function radialModel(coefficients,halfField) {
  if (!Array.isArray(coefficients) || coefficients.length !== 4 || !coefficients.every(Number.isFinite)) {
    throw Error('photoBadRadial')
  }
  const [k1,k2,k3,k4] = coefficients
  const forward = angle => {
    const sq = angle * angle
    return angle * (1 + sq*(k1 + sq*(k2 + sq*(k3 + sq*k4))))
  }
  let previous = 0
  for (let i = 1; i <= 512; i++) {
    const current = forward(halfField * i / 512)
    if (!Number.isFinite(current) || current <= previous || current >= Math.PI - .0001) throw Error('photoBadRadial')
    previous = current
  }
  return forward
}

export function sourceProjection(width,height,settings) {
  if (settings.format === 'panorama') {
    return {
      ray(x,y) {
        const longitude = (x / width - .5) * TAU
        const latitude = (.5 - y / height) * Math.PI
        const c = Math.cos(latitude)
        return [Math.sin(longitude) * c,Math.sin(latitude),Math.cos(longitude) * c]
      },
      pixel([x,y,z]) {
        return [wrap(Math.atan2(x,z) / TAU + .5) * width, (.5 - Math.asin(clamp(y,-1,1)) / Math.PI) * height]
      },
    }
  }

  const [baseRadius, baseAngle] = lenses[settings.lens] ?? lenses.equidistant
  const halfField = settings.fov * RAD / 2
  const radial = settings.radial?.some(Boolean) ? radialModel(settings.radial,halfField) : null
  const radiusAt = angle => baseRadius(radial ? radial(angle) : angle)
  const angleAt = value => {
    if (!radial) return baseAngle(value)
    let low = 0
    let high = halfField
    for (let i = 0; i < 25; i++) {
      const mid = (low + high) / 2
      if (radiusAt(mid) < value) low = mid
      else high = mid
    }
    return (low + high) / 2
  }
  const lensRadius = radiusAt(halfField)
  const centerX = settings.centerX * width
  const centerY = settings.centerY * height
  const radius = settings.diameter * Math.min(width,height) / 2
  return {
    ray(x,y) {
      const dx = (x - centerX) / radius
      const dy = (centerY - y) / radius
      const distance = Math.hypot(dx,dy)
      if (distance > 1) return null
      if (distance === 0) return [0,0,1]
      const angle = angleAt(distance * lensRadius)
      const scale = Math.sin(angle) / distance
      return [dx * scale,dy * scale,Math.cos(angle)]
    },
    pixel([x,y,z]) {
      const transverse = Math.hypot(x,y)
      const angle = Math.atan2(transverse,z)
      if (angle > halfField + 1e-8) return null
      if (!transverse) return centerX >= 0 && centerX < width && centerY >= 0 && centerY < height ? [centerX,centerY] : null
      const scale = radius * radiusAt(angle) / lensRadius / transverse
      const px = centerX + x * scale
      const py = centerY - y * scale
      return px >= 0 && px < width && py >= 0 && py < height ? [px,py] : null
    },
  }
}

function cameraUp(tilt,direction) {
  const angle = tilt * RAD
  const bearing = direction * RAD
  return [Math.sin(bearing) * Math.sin(angle),Math.cos(bearing) * Math.sin(angle),Math.cos(angle)]
}

// The zenith is stored in camera coordinates, so a physical camera turn uses the inverse rotation.
export function turnCameraQuarter(tilt,direction,turn) {
  const [x,y,z] = cameraUp(tilt,direction)
  const [right,top,forward] = {up:[x,-z,y],down:[x,z,-y],left:[z,y,-x],right:[-z,y,x]}[turn]
  const nextTilt = Math.atan2(Math.hypot(right,top),forward) / RAD
  const nextDirection = Math.atan2(right,top) / RAD
  return {
    tilt: Math.round(nextTilt * 1e8) / 1e8,
    tiltDirection: Math.hypot(right,top) < 1e-10 ? direction : (Math.round(nextDirection * 1e8) / 1e8 + 360) % 360,
  }
}

export function cameraFrame(projection,width,height,settings) {
  const {format,tilt,roll,tiltDirection,azimuth,reference,zenith,horizon,mirrored} = settings
  const pointRay = point => point && projection.ray(point.x * width,point.y * height)
  const rollAngle = roll * RAD
  const assumedUp = format === 'panorama' ? [Math.sin(rollAngle),Math.cos(rollAngle),0] :
    cameraUp(tilt,tiltDirection ?? roll)
  const horizonRays = horizon?.map(pointRay)
  let levelUp
  if (horizonRays?.length === 2 && horizonRays.every(Boolean)) {
    levelUp = unit(cross(...horizonRays))
    if (levelUp && dot(levelUp,assumedUp) < 0) levelUp = levelUp.map(n => -n)
  }
  const zenithRay = pointRay(zenith)
  if ((zenith && !zenithRay) || (horizonRays?.length === 2 && !levelUp)) throw Error('photoInvalidLevel')
  const up = zenithRay ?? levelUp ?? assumedUp
  const referenceRay = pointRay(reference)
  const defaultBearing = format === 'panorama' ? [0,0,-1] : [0,1,0]
  const bearing = unit(horizontal(referenceRay ?? defaultBearing,up)) ?? unit(horizontal([0,0,1],up)) ?? [1,0,0]
  const handedness = mirrored ? -1 : 1
  const side = cross(bearing,up).map(n => n * handedness)
  const c = Math.cos(azimuth * RAD)
  const s = Math.sin(azimuth * RAD)
  const north = bearing.map((n,i) => n * c - side[i] * s)
  const east = cross(north,up).map(n => n * handedness)
  return {north,east,up}
}

export function skyRay(frame,azimuth,elevation) {
  const horizontal = Math.cos(elevation)
  const north = Math.cos(azimuth) * horizontal
  const east = Math.sin(azimuth) * horizontal
  const up = Math.sin(elevation)
  return frame.up.map((z,i) => z * up + frame.north[i] * north + frame.east[i] * east)
}

export function cameraBearing(frame,ray) {
  const east = dot(ray,frame.east)
  const north = dot(ray,frame.north)
  return [Math.atan2(east,north) / RAD, Math.atan2(dot(ray,frame.up),Math.hypot(east,north)) / RAD]
}

function domeCamera({yaw,pitch,fov}) {
  const heading = yaw * RAD
  const incline = pitch * RAD
  const sinHeading = Math.sin(heading)
  const cosHeading = Math.cos(heading)
  const sinIncline = Math.sin(incline)
  const cosIncline = Math.cos(incline)
  const extent = fov * RAD / 2
  return (x,y) => {
    const radius = Math.hypot(x,y)
    if (radius > 1) return
    const angle = radius * extent
    const radialScale = radius ? Math.sin(angle) / radius : extent
    const depth = Math.cos(angle)
    const forward = cosIncline * depth - y * radialScale * sinIncline
    const right = x * radialScale
    const up = sinIncline * depth + y * radialScale * cosIncline
    if (up < -1e-10) return
    const east = sinHeading * forward + cosHeading * right
    const north = cosHeading * forward - sinHeading * right
    return [Math.atan2(east,north) / RAD, Math.atan2(Math.max(0,up),Math.hypot(east,north)) / RAD]
  }
}

export function domeBearing(view,x,y) {
  return domeCamera(view)(x,y)
}

// Project a geographic direction into the same circular viewport used to sample the dome.
export function domePoint({yaw,pitch,fov},azimuth,elevation,clampToRim = false) {
  const bearing = (azimuth-yaw) * RAD
  const incline = pitch * RAD
  const height = elevation * RAD
  const horizontal = Math.cos(height) * Math.cos(bearing)
  const vertical = Math.sin(height)
  const right = Math.cos(height) * Math.sin(bearing)
  const up = vertical * Math.cos(incline) - horizontal * Math.sin(incline)
  const depth = horizontal * Math.cos(incline) + vertical * Math.sin(incline)
  const distance = Math.hypot(right,up)
  const angle = Math.atan2(distance,depth)
  const extent = fov * RAD / 2
  const outside = angle > extent + 1e-10
  if (elevation < 0 || (outside && !clampToRim)) return
  if (outside && distance <= 1e-12) return [0,-1]
  const scale = distance > 1e-12 ? Math.min(1,angle / extent) / distance : 0
  return [right * scale,up * scale]
}

export function skySource(source,settings) {
  const {width,height,data} = source
  const projection = sourceProjection(width,height,settings)
  const frame = cameraFrame(projection,width,height,settings)
  const exposure = 2 ** (settings.exposure ?? 0)
  const contrast = 1 + (settings.contrast ?? 0)
  const correction = settings.elevation?.length ? elevationLookup(validateElevation(settings.elevation)) : null

  function pixel(azimuth,elevation) {
    const apparent = correction && elevation >= 0 ? correction(elevation) : elevation
    return projection.pixel(skyRay(frame,azimuth * RAD,apparent * RAD))
  }

  function sample(point,output,to) {
    const [px,py] = point
    const x0 = Math.floor(px)
    const y0 = clamp(Math.floor(py),0,height-1)
    const x1 = settings.format === 'panorama' ? (x0 + 1) % width : Math.min(x0 + 1,width-1)
    const y1 = Math.min(y0 + 1,height-1)
    const dx = px - x0
    const dy = clamp(py - y0,0,1)
    for (let i = 0; i < 3; i++) {
      const top = data[(y0 * width + x0)*4+i] * (1-dx) + data[(y0 * width + x1)*4+i] * dx
      const bottom = data[(y1 * width + x0)*4+i] * (1-dx) + data[(y1 * width + x1)*4+i] * dx
      output[to+i] = ((top * (1-dy) + bottom * dy) * exposure - 128) * contrast + 128
    }
    output[to+3] = 255
  }
  return {pixel,sample,frame,projection}
}

// Sections are in sky coordinates and may cross north (for example 330°–30°).
export function cleanSkySections(sky,sections) {
  if (!sections.length) return sky
  return {...sky,pixel(azimuth,elevation) {
    const remainder = azimuth % 360
    const bearing = remainder < 0 ? remainder + 360 : remainder
    const removed = sections.some(({start,end,low,high}) => elevation >= low && elevation <= high &&
      (start < end ? bearing >= start && bearing < end : bearing >= start || bearing < end))
    return removed ? null : sky.pixel(azimuth,elevation)
  }}
}

export function convertSky(source,size,settings,sky = skySource(source,settings)) {
  const output = new Uint8ClampedArray(size * size * 4)
  const radius = size / 2
  let visible = 0
  let disc = 0
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (x + .5 - radius) / radius
      const dy = (radius - y - .5) / radius
      const distance = Math.hypot(dx,dy)
      if (distance > 1) continue
      disc++
      const point = sky.pixel(Math.atan2(dx,dy) / RAD,(1 - distance) * 90)
      if (!point) continue
      sky.sample(point,output,(y * size + x) * 4)
      visible++
    }
  }
  return {data:output,coverage:disc ? visible / disc : 0}
}

export function renderDome(sky,size,view) {
  const output = new Uint8ClampedArray(size * size * 4)
  const bearing = domeCamera(view)
  for (let y = 0; y < size; y++) {
    const dy = 1 - (y + .5) * 2 / size
    for (let x = 0; x < size; x++) {
      const dx = (x + .5) * 2 / size - 1
      const direction = bearing(dx,dy)
      const point = direction && sky.pixel(...direction)
      if (point) sky.sample(point,output,(y * size + x) * 4)
    }
  }
  return output
}
