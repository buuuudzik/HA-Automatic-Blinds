import test from 'node:test'
import assert from 'node:assert/strict'
import {entityToken,matchingEntities} from '../web/entity-picker.js'

test('suggestions search labels and identifiers within a field’s domains and prefer relevant device classes',() => {
  const temperature = {id:'sensor.ganek_temp',name:'Temperatura w ganku',deviceClass:'temperature'}
  const lux = {id:'sensor.ganek_lux',name:'Jasność w ganku',deviceClass:'illuminance'}
  const otherDomain = {id:'binary_sensor.ganek',name:'Jasność w ganku'}
  const catalog = [temperature,lux,otherDomain]
  const search = query => matchingEntities(catalog,['sensor'],['illuminance'],{query,otherIds:[]})
  assert.deepEqual(search(''),[lux,temperature])
  assert.deepEqual(search('JASNOSC ganku'),[lux])
  assert.deepEqual(search('ganek_temp'),[temperature])
  assert.deepEqual(search('binary_sensor'),[])
})

test('multi-select caret identifies the edited token and excludes the other picked contacts',() => {
  const value = 'binary_sensor.door, Okno w kuchni, binary_sensor.garage'
  const token = entityToken(value,value.indexOf('kuchni'),true)
  assert.equal(token.query,'Okno w kuchni')
  assert.deepEqual(token.otherIds,['binary_sensor.door','binary_sensor.garage'])
  assert.deepEqual(entityToken('binary_sensor.door, ',20,true).otherIds,['binary_sensor.door'])
  assert.equal(entityToken('binary_sensor.door, ',20,true).query,'')
})
