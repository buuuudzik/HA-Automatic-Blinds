import {join} from 'node:path'
import {stat} from 'node:fs/promises'
import {enableIntegrationConfig,integrationConfigStatus,integrationEntry} from './integration-config.mjs'
import {installWidgets,widgetStatus} from './widget-files.mjs'
import {startWidgetBridge} from './widget-bridge.mjs'
import {MAX_CONFIG_BYTES} from './web/solar-grid.js'
import {pathToFileURL} from 'node:url'
import {createServer} from 'node:http'
import {readFile} from 'node:fs/promises'
import {createHomeAssistant} from './home-assistant.mjs'
import {createRuntime} from './runtime.mjs'

const appVersion = readFile(new URL('./config.yaml', import.meta.url), 'utf8')
  .then(config => config.match(/^version:\s*["']?([\w.+-]+)/m)?.[1] ?? null)
  .catch(() => null)

const assets = new Map([
  ['', ['index.html','text/html']],
  ['app.js', ['app.js','text/javascript']],
  ['scene-schedule.js', ['scene-schedule.js','text/javascript']],
  ['config-editor.js', ['config-editor.js','text/javascript']],
  ['entity-picker.js', ['entity-picker.js','text/javascript']],
  ...['solar-grid.js','solar-map.js','sun-paths.js','sun-marker.js','solar-schedule.js','conditions-view.js','widget-setup.js','automatic-blinds-cards.js','blind-visual.js','zone-preset.js','photo-converter.js','photo-projection.js'].map(file => [file,[file,'text/javascript']]),
  ['translations.js', ['translations.js','text/javascript']],
  ['style.css', ['style.css','text/css']],
])

function json(response, status, value) {
  response.writeHead(status, {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'})
  response.end(JSON.stringify(value))
}

async function body(request) {
  if (request.headers['content-type']?.split(';')[0] !== 'application/json') throw new Error('Expected application/json.')
  const chunks = []
  let length = 0
  for await (const chunk of request) {
    length += chunk.length
    if (length > MAX_CONFIG_BYTES) throw new Error('Configuration exceeds 12 MB.')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

export function createApp(runtime, {ingress = '172.30.32.2', home = '/homeassistant', dev = false} = {}) {
  const configPath = join(home,'configuration.yaml')
  let pendingSetup = Promise.resolve()

  async function setupStatus() {
    const integration = dev ? {configured:false} : await integrationConfigStatus(configPath).catch(error => ({
      configured:null, configError:error.message,
    }))
    return {...await widgetStatus(home),...integration,entry:integrationEntry,editable:!dev}
  }

  return createServer(async (request,response) => {
    if (request.socket.remoteAddress !== ingress) return json(response,403,{error:'Access denied.'})
    const url = new URL(request.url,'http://localhost')
    const path = url.pathname.replace(/^\//,'')
    try {
      if (request.method === 'GET') {
        if (path === 'api/version') return json(response,200,{version:await appVersion})
        if (path === 'api/status') return json(response,200,runtime.status({includeConfig:url.searchParams.get('config') !== '0'}))
        if (path === 'api/entities') return json(response,200,runtime.entityCatalog())
        if (path === 'api/conditions') return json(response,200,await runtime.conditions())
        if (path === 'api/config') return json(response,200,runtime.configuration())
        const asset = assets.get(path)
        if (asset) {
          const content = await readFile(new URL('web/' + asset[0],import.meta.url))
          response.writeHead(200, {
            'Content-Type':asset[1] + '; charset=utf-8',
            'Cache-Control':'no-cache',
            'X-Content-Type-Options':'nosniff',
            'Content-Security-Policy':"default-src 'self'; img-src 'self' data: blob:; object-src 'none'; base-uri 'none'",
          })
          return response.end(content)
        }
      }
      if (request.method === 'GET' && path === 'api/widgets/view') return json(response,200,runtime.widgetView())
      if (request.method === 'GET' && path === 'api/widgets/setup') return json(response,200,await setupStatus())
      if (request.method === 'POST' && ['api/widgets/install','api/widgets/configure'].includes(path)) {
        if (dev) throw new Error('Widget installation is available in the Home Assistant app.')
        await body(request)
        const work = pendingSetup.then(async () => {
          if (path.endsWith('/install')) await installWidgets(home)
          else await enableIntegrationConfig(configPath)
          return setupStatus()
        })
        pendingSetup = work.catch(() => {})
        return json(response,200,await work)
      }
      if (path === 'api/config' && ['POST','PUT'].includes(request.method)) {
        const configuration = await body(request)
        if (request.method === 'PUT') await runtime.saveConfiguration(configuration)
        else await runtime.import(configuration)
        return json(response,200,{ok:true})
      }
      if (request.method === 'PUT' && path === 'api/config/settings') {
        await runtime.saveSettings(await body(request))
        return json(response,200,{ok:true})
      }
      if (request.method === 'PUT' && path === 'api/config/zone') {
        await runtime.saveZone(await body(request))
        return json(response,200,{ok:true})
      }
      if (request.method === 'POST' && path === 'api/resume-night-blind') {
        return json(response,200,await runtime.resumeNightBlind(await body(request)))
      }
      if (request.method === 'POST' && path === 'api/zone-movement') {
        return json(response,200,await runtime.moveZone(await body(request)))
      }
      if (request.method === 'POST' && path === 'api/locks') {
        await runtime.changeLock(await body(request))
        return json(response,200,{ok:true})
      }
      if (request.method === 'POST' && path === 'api/simulate') {
        return json(response,200,runtime.simulate(await body(request)))
      }
      if (request.method === 'POST' && path === 'api/control') {
        await runtime.arm((await body(request)).armed)
        return json(response,200,{ok:true})
      }
      return json(response,404,{error:'Not found.'})
    } catch (error) {
      return json(response,400,{error:error.message})
    }
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const local = process.env.AUTOMATIC_BLINDS_DEV === '1'
  const ha = createHomeAssistant({
    token:process.env.SUPERVISOR_TOKEN,
    core:process.env.AUTOMATIC_BLINDS_HA_URL,
  })
  const runtime = createRuntime({ha, file:process.env.AUTOMATIC_BLINDS_DATA ?? '/data/automatic-blinds.json'})
  const home = '/homeassistant'
  let bridge
  if (!local) {
    try {
      bridge = await startWidgetBridge(runtime,home)
    } catch (error) {
      console.warn('Automatic Blinds widget bridge:',error.message)
    }
    try {
      if ((await stat(join(home,'www','automatic_blinds'))).isDirectory()) await installWidgets(home)
    } catch (error) {
      if (error.code !== 'ENOENT') console.warn('Automatic Blinds widgets:',error.message)
    }
  }
  const http = createApp(runtime, local ? {ingress:'127.0.0.1',dev:true} : {home})
  http.listen(Number(process.env.AUTOMATIC_BLINDS_PORT ?? 8099),local ? '127.0.0.1' : '0.0.0.0')
  for (const signal of ['SIGINT','SIGTERM']) process.once(signal,async () => {
    http.close()
    bridge?.close()
    bridge?.closeAllConnections()
    await runtime.stop()
  })
}
