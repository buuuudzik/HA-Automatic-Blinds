import test from 'node:test'
import assert from 'node:assert/strict'
import {createConditionsMonitor,lightAssessment} from '../conditions.mjs'
import {roomPolicies} from '../room-rules.mjs'

const minute = 60_000
const time = Date.parse('2026-12-04T10:00:00Z')
const samples = values => values.map((lux,i) => ({at:time+i*minute,lux}))

test('porch model waits for stable readings and detects switches with a dead band',() => {
  assert.equal(lightAssessment(samples([12000,15000,13500]),10000,time+2*minute).state,'bright')
  assert.equal(lightAssessment(samples([5000,7000,6300]),10000,time+2*minute).state,'dim')
  assert.equal(lightAssessment(samples([7000,13000,9500,6000]),10000,time+3*minute).state,'variable')
  assert.equal(lightAssessment(samples([9700,10500,9500,10200]),10000,time+3*minute).state,'settling')
  assert.equal(lightAssessment(samples([12000,15000,13500]),10000,time+4*minute).state,'missing')
})

test('monitor converts sensor units and uses one cached hourly Home Assistant request',async () => {
  const entities = {temperature:'sensor.temp',humidity:'sensor.rh',porchIlluminance:'sensor.lux',weather:'weather.home'}
  const state = (state,unit) => ({state,attributes:{unit_of_measurement:unit}})
  const states = new Map([
    [entities.temperature,state('50','°F')],[entities.humidity,state('80','%')],[entities.porchIlluminance,state('12','klx')],
    [entities.weather,{attributes:{temperature_unit:'°F'}}],
  ])
  let requests = 0
  const monitor = createConditionsMonitor({now:() => time,states:() => states,connected:() => true,config:() => ({entities,settings:{}}),
    ha:{async call(type,request) {
      requests++
      assert.equal(type,'call_service')
      assert.equal(request.return_response,true)
      assert.equal(request.service_data.type,'hourly')
      return {response:{[entities.weather]:{forecast:[
        {datetime:new Date(time+60*minute).toISOString(),temperature:50,cloud_coverage:60,condition:'partlycloudy'},
        {datetime:new Date(time+120*minute).toISOString(),temperature:46,precipitation_probability:70},
      ]}}}
    }},
  })
  const live = await monitor.snapshot()
  assert.equal(live.temperature,10)
  assert.equal(live.humidity,80)
  assert.equal(live.lux,12000)
  assert.ok(live.dewPoint > 6 && live.dewPoint < 7)
  const forecast = await monitor.snapshot()
  assert.deepEqual(forecast.forecast.map(row => row.risk),['variable','wet'])
  assert.equal(forecast.forecast[0].temperature,10)
  assert.equal(requests,1)
})

test('winter room rule uses stable light only while cold and below the indoor target',() => {
  const entities = {sunStatus:'sun.sun'}
  const zone = {id:'office',presenceSensor:'binary_sensor.office',indoorTemperature:'sensor.office',
    whenPresent:'hold',whenAbsent:'winter'}
  const states = new Map([[entities.sunStatus,{attributes:{elevation:22}}],
    [zone.presenceSensor,{state:'off'}],[zone.indoorTemperature,{state:'18',attributes:{unit_of_measurement:'°C'}}]])
  const evaluate = (state,temperature = 2) => roomPolicies({zones:[zone],entities},states,{temperature,light:{state}}).get('office')
  assert.equal(evaluate('bright').target,0)
  assert.equal(evaluate('dim').target,100)
  assert.equal(evaluate('variable').hold,true)
  assert.equal(evaluate('bright',15).target,undefined)
  states.get(zone.indoorTemperature).state = '22'
  assert.equal(evaluate('dim').target,undefined)
})
