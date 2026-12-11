export function conditionsView(data,{t,escape,language,timeZone}) {
  const title = '<h2>' + escape(t('conditions')) + '</h2>'
  if (!data) return '<section class="panel">' + title + '<p>' + escape(t('conditionsLoading')) + '</p></section>'
  if (data.error) return '<section class="panel">' + title + '<p>' + escape(t('conditionsError')) + '</p></section>'
  const number = new Intl.NumberFormat(language,{maximumFractionDigits:1})
  const time = new Intl.DateTimeFormat(language,{timeZone,dateStyle:'short',timeStyle:'short'})
  const value = (reading,unit) => reading === undefined ? '—' : number.format(reading) + ' ' + unit
  const label = key => escape(t(key))
  const reading = (key,reading,unit,id) => `<div><dt>${label(key)}</dt>
    <dd>${escape(value(reading,unit))}</dd>${id ? `<small class="entity">${escape(id)}</small>` : ''}</div>`
  const samples = data.points.slice(-60)
  const maxLux = Math.max(data.threshold,...samples.map(point => point.lux ?? 0))
  const state = data.light.state
  const trends = samples.filter(sample => sample.lux !== undefined)
  const forecast = data.forecast.map(row => `<tr><td>${escape(time.format(row.at))}</td>
    <td>${row.condition ? label(row.condition) : '—'}</td>
    <td>${escape(value(row.temperature,'°C'))}</td><td>${escape(value(row.humidity,'%'))}</td>
    <td>${escape(value(row.cloud,'%'))}</td><td>${escape(value(row.rainChance,'%'))}</td>
    <td>${label('forecast-' + row.risk)}</td></tr>`).join('')
  const severe = data.forecast.find(row => row.risk !== 'steady' && row.risk !== 'missing')
  const history = data.points.filter(point => [point.temperature,point.humidity,point.lux].some(value => value !== undefined)).reverse()
  return `<section class="panel">
    <div class="zone-head">${title}<span class="pill">${label('light-' + state)}</span></div>
    ${!data.connected ? `<p class="notice">${label('disconnected')}</p>` : ''}
    <dl class="conditions-readings">
      ${reading('temperature',data.temperature,'°C',data.entities.temperature)}
      ${reading('humidity',data.humidity,'%',data.entities.humidity)}
      ${reading('porchIlluminance',data.lux,'lx',data.entities.porchIlluminance)}
      ${reading('dewPoint',data.dewPoint,'°C')}
      ${reading('cloudCoverage',data.cloud,'%',data.entities.weather)}
      ${reading('windSpeed',data.wind,'km/h',data.entities.windSpeed)}
    </dl>
    <p>${label('lightHint-' + state)}</p>
    ${data.thermal === 'missing' ? '' : `<p class="muted">${label('thermal-' + data.thermal)}</p>`}
    <p class="muted">${label('porchLuxThreshold')} · ${escape(value(data.threshold,'lx'))}
      · ${label('lightSwitches')} · ${data.light.switches}</p>
    ${trends.length > 1 ? `<figure class="conditions-trend">
      <figcaption>${label('porchTrend')} · ${escape(value(maxLux,'lx'))}</figcaption>
      <div class="conditions-bars" role="img" aria-label="${label('porchTrend')}">
        ${samples.map(point => `<meter min="0" max="${maxLux}" value="${point.lux ?? 0}"
          title="${escape(time.format(point.at) + ' · ' + value(point.lux,'lx'))}"></meter>`).join('')}
      </div>
      <div class="conditions-times"><small>${escape(time.format(samples[0].at))}</small><small>${escape(time.format(samples.at(-1).at))}</small></div>
    </figure>` : ''}
  </section>
  <section class="panel">
    <h2>${label('hourlyWeather')}</h2>
    <p class="muted">${data.entities.weather ? escape(data.entities.weather) + ' · ' : ''}${label('forecastState-' + data.forecastState)}
      ${data.forecastAt === undefined ? '' : ' · ' + escape(time.format(data.forecastAt))}</p>
    ${severe ? `<p><strong>${label('forecast-' + severe.risk)}</strong> · ${escape(time.format(severe.at))}</p>` : ''}
    ${forecast ? `<div class="table-wrap"><table><thead><tr>
      ${['at','weather','temperature','humidity','cloudCoverage','rainProbability','conditions'].map(key => '<th scope="col">' + label(key) + '</th>').join('')}
      </tr></thead><tbody>${forecast}</tbody></table></div>` : ''}
    <p class="muted">${label('forecastLimit')}</p>
  </section>
  ${history.length ? `<details class="panel" id="conditions-history"><summary>${label('conditionsHistory')}</summary>
    <div class="table-wrap conditions-history"><table><thead><tr>
      ${['at','temperature','humidity','porchIlluminance'].map(key => '<th scope="col">' + label(key) + '</th>').join('')}
      </tr></thead><tbody>${history.map(row => `<tr><td>${escape(time.format(row.at))}</td><td>${escape(value(row.temperature,'°C'))}</td>
        <td>${escape(value(row.humidity,'%'))}</td><td>${escape(value(row.lux,'lx'))}</td></tr>`).join('')}</tbody></table></div>
    </details>` : ''}`
}
