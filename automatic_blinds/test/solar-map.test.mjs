import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {AutomaticBlinds, createMemoryStore} from '../core.mjs'
import {validateConfig} from '../configuration.mjs'
import {CELLS, EMPTY_MASK, combineWindows, continuousSolarRange, solarCell} from '../web/solar-grid.js'
import {calculateSunPaths} from '../web/sun-paths.js'

const base = JSON.parse(readFileSync(new URL('../../examples/basic.json',import.meta.url)))
const window = (index,level) => ({
  name:'Window', mask:EMPTY_MASK.slice(0,index) + level + EMPTY_MASK.slice(index + 1),
  rotation:0, projection:'panorama', crop:{x:.5,y:.5,zoom:1},
})

test('solar grid wraps north, includes the zenith, and merges the highest level',() => {
  assert.equal(solarCell(360,0),0)
  assert.equal(solarCell(-.1,0),95)
  assert.equal(solarCell(359.9,90),CELLS - 1)
  assert.equal(solarCell(180,-.1),-1)
  assert.equal(combineWindows([window(0,1),window(0,3),window(CELLS - 1,2)]),'3' + '0'.repeat(CELLS - 2) + '2')
})

test('solar map changes the shading decision only when enabled and keeps weather gates',() => {
  const config = structuredClone(base)
  const zone = config.zones[0]
  zone.solarMap = {enabled:true,windows:[window(solarCell(0,35),2)]}
  const timestamp = Date.parse('2026-07-12T12:15:00Z')
  const cover = zone.blinds[0].entityId
  const fixtures = new Map([
    [config.entities.sunStatus,{state:'above_horizon',attributes:{azimuth:0,elevation:35}}],
    [config.entities.enabledStatus,{state:'on'}],
    [config.entities.dayNightScene,{state:'on'}],
    [config.entities.temperature,{state:'23'}],
    [cover,{state:'open',attributes:{current_position:100}}],
  ])
  const clock = new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Warsaw',hour:'2-digit',minute:'2-digit'})
  const store = createMemoryStore()
  const run = () => new AutomaticBlinds(validateConfig(config),() => timestamp,store,fixtures,clock).onScheduleEvent()
  assert.equal(run()[0].payload.data.position,5)
  assert.match(store.get('summary').zones[0].sunInWindow,/level 2/)
  fixtures.set(config.entities.weather,{state:'rainy'})
  assert.equal(run().length,0)
  assert.match(store.get('summary').zones[0].sunInWindow,/rain/)
  zone.solarMap.enabled = false
  assert.equal(run().length,0)
  assert.match(store.get('summary').zones[0].sunInWindow,/outside window/)
  zone.solarMap.enabled = true
  zone.solarMap.windows[0].mask = EMPTY_MASK
  assert.throws(() => validateConfig(config),/empty active mask/)
})

test('annual paths bracket today and today follows the Home Assistant date',() => {
  const now = Date.parse('2026-12-03T23:30:00Z')
  const [min,max,today] = calculateSunPaths({latitude:52.23,longitude:21.01},'Europe/Warsaw',now)
  assert.equal(today.date,'2026-12-04')
  assert.equal(today.points.length,288)
  assert.match(min.date,/^2026-12-/)
  assert.match(max.date,/^2026-06-/)
  const peak = path => Math.max(...path.points.map(point => point.elevation))
  assert.ok(peak(min) < peak(today) && peak(today) < peak(max))
})

test('continuous range keeps the clockwise span across north without rounding to cells',() => {
  const range = {
    azimuthDirection:355.5,azimuthMinOffset:-14.75,azimuthMaxOffset:27.5,elevationMin:8.2,elevationMax:41.7,
  }
  assert.deepEqual(continuousSolarRange(range),{start:340.75,span:42.25,lower:8.2,upper:41.7})
  assert.deepEqual(continuousSolarRange({
    ...range,azimuthMinOffset:-200,azimuthMaxOffset:200,elevationMin:-10,elevationMax:110,
  }),{start:175.5,span:360,lower:0,upper:90})
  assert.equal(continuousSolarRange({...range,azimuthMinOffset:50}),null)
})
