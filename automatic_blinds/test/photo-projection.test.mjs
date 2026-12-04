import test from 'node:test'
import assert from 'node:assert/strict'
import {cameraBearing,cleanSkySections,cameraFrame,convertSky,legacyElevation,domeBearing,domePoint,radialModel,renderDome,skyRay,skySource,sourceProjection,turnCameraQuarter,validateElevation} from '../web/photo-projection.js'

const settings = {format:'fisheye',lens:'equidistant',diameter:1,centerX:.5,centerY:.5,
  fov:180,tilt:0,roll:0,azimuth:0,mirrored:false}
const near = (a,b) => assert.ok(Math.abs(a-b) < .001,`${a} does not match ${b}`)
const pointNear = (actual,expected) => actual.forEach((value,i) => near(value,expected[i]))

test('circular lens projection round trips with optional radial coefficients',() => {
  for (const lens of ['equidistant','equisolid','stereographic']) {
    const model = sourceProjection(200,200,{...settings,lens,radial:[.035,-.002,0,0]})
    for (const point of [[100,100],[113,70],[25,111],[185,108]]) {
      pointNear(model.pixel(model.ray(...point)),point)
    }
    assert.equal(model.pixel([0,0,-1]),null)
  }
  assert.throws(() => radialModel([-1,0,0,0],Math.PI/2),/photoBadRadial/)
})

test('camera frame maps a marked eastern landmark, centers zenith and can level a horizontal camera',() => {
  const model = sourceProjection(200,200,settings)
  const frame = cameraFrame(model,200,200,{...settings,azimuth:90,reference:{x:.8,y:.5}})
  pointNear(skyRay(frame,0,Math.PI/2),[0,0,1])
  pointNear(skyRay(frame,Math.PI/2,0),[1,0,0])
  pointNear(skyRay(frame,0,0),[0,1,0])
  const horizontal = cameraFrame(model,200,200,{...settings,tilt:90,horizon:[{x:.5,y:.5},{x:.9,y:.5}]})
  pointNear(horizontal.up,[0,1,0])
  for (const [direction,expected] of [[0,[100,50]],[90,[150,100]],[180,[100,150]],[270,[50,100]],[360,[100,50]]]) {
    const tilted = cameraFrame(model,200,200,{...settings,tilt:45,tiltDirection:direction})
    pointNear(model.pixel(tilted.up),expected)
  }
  assert.deepEqual(turnCameraQuarter(0,0,'up'),{tilt:90,tiltDirection:180})
  assert.deepEqual(turnCameraQuarter(0,0,'right'),{tilt:90,tiltDirection:270})
  let pose = {tilt:37.5,tiltDirection:26.3}
  for (let i = 0; i < 4; i++) pose = turnCameraQuarter(pose.tilt,pose.tiltDirection,'right')
  pointNear([pose.tilt,pose.tiltDirection],[37.5,26.3])
  assert.throws(() => cameraFrame(model,200,200,{...settings,horizon:[{x:.5,y:.5},{x:.5,y:.5}]}),/photoInvalidLevel/)
})

test('panorama covers the entire sky disc while a sideways single fisheye leaves unobserved areas',() => {
  const zenith = {yaw:180,pitch:90,fov:180}
  pointNear(domeBearing(zenith,0,1),[0,0])
  pointNear(domeBearing(zenith,0,.5),[0,45])
  pointNear(domePoint(zenith,0,0),[0,1])
  pointNear(domePoint(zenith,90,0),[-1,0])
  pointNear(domePoint(zenith,180,0),[0,-1])
  pointNear(domePoint(zenith,270,0),[1,0])
  const eastHorizon = {yaw:90,pitch:25,fov:80}
  const pin = domePoint(eastHorizon,90,0)
  pointNear(domeBearing(eastHorizon,...pin),[90,0])
  assert.equal(domePoint(eastHorizon,270,0),undefined)
  pointNear(domePoint(eastHorizon,270,0,true),[0,1])
  pointNear(domePoint({yaw:0,pitch:0,fov:35},180,0,true),[0,-1])
  pointNear(domePoint({yaw:0,pitch:0,fov:35},90,0,true),[1,0])
  assert.equal(domeBearing(zenith,0,0)[1],90)
  assert.equal(domeBearing(zenith,1,1),undefined)
  assert.equal(domeBearing({yaw:0,pitch:0,fov:80},0,-.5),undefined)
  const source = {width:200,height:100,data:new Uint8ClampedArray(200 * 100 * 4).fill(100)}
  const pano = convertSky(source,60,{...settings,format:'panorama'})
  assert.equal(pano.coverage,1)
  assert.equal(pano.data[3],0)
  const fisheye = convertSky(source,60,{...settings,tilt:90})
  near(fisheye.coverage,.5)
})

test('the legacy elevation table is declarative, validated and sampled in the right direction',() => {
  const table = validateElevation(legacyElevation)
  assert.equal(table.length,91)
  assert.deepEqual(table[40],[40,-5])
  assert.deepEqual(table[89],[89,-1])
  assert.throws(() => validateElevation([[20,-21]]),/photoBadTable/)
  assert.throws(() => validateElevation([[35,1],[35,2]]),/photoBadTable/)
  assert.throws(() => validateElevation([[90,-1]]),/photoBadTable/)
  const size = 96
  const pixels = new Uint8ClampedArray(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) pixels[(y*size+x)*4] = y * 2
  }
  const source = {width:size,height:size,data:pixels}
  const plain = convertSky(source,size,settings)
  const corrected = convertSky(source,size,{...settings,elevation:legacyElevation})
  const pixel = (35*size+48)*4
  assert.ok(corrected.data[pixel] < plain.data[pixel], 'Lower apparent elevation samples farther toward the northern rim')
})

test('fisheye dome sees the zenith and horizon and clips directions outside the sky',() => {
  pointNear(domeBearing({yaw:90,pitch:25,fov:80},0,0),[90,25])
  pointNear(domeBearing({yaw:0,pitch:0,fov:80},1,0),[40,0])
  pointNear(domeBearing({yaw:0,pitch:0,fov:80},0,1),[0,40])
  const zenith = {yaw:180,pitch:90,fov:180}
  pointNear(domeBearing(zenith,0,1),[0,0])
  pointNear(domeBearing(zenith,0,.5),[0,45])
  assert.equal(domeBearing(zenith,0,0)[1],90)
  assert.equal(domeBearing(zenith,1,1),undefined)
  assert.equal(domeBearing({yaw:0,pitch:0,fov:80},0,-.5),undefined)
  const source = {width:200,height:100,data:new Uint8ClampedArray(200 * 100 * 4).fill(100)}
  const sky = skySource(source,{...settings,format:'panorama'})
  pointNear(cameraBearing(sky.frame,skyRay(sky.frame,Math.PI / 2,Math.PI / 6)),[90,30])
  const before = renderDome(sky,5,{yaw:179,pitch:0,fov:80})
  const after = renderDome(sky,5,{yaw:-181,pitch:0,fov:80})
  assert.deepEqual(before,after)
  assert.equal(after[(5*2+2)*4+3],255)
})

test('photo cleanup removes selected ranges across north without altering the source sampler',() => {
  const sky = {pixel:(az,el) => [az,el]}
  const clean = cleanSkySections(sky,[{start:330,end:30,low:10,high:40},{start:270,end:360,low:50,high:90}])
  for (const [az,el] of [[350,20],[-10,20],[10,40],[300,70]]) assert.equal(clean.pixel(az,el),null)
  for (const [az,el] of [[30,20],[350,2],[0,70],[180,30]]) pointNear(clean.pixel(az,el),[az,el])
  pointNear(sky.pixel(350,20),[350,20])
})
