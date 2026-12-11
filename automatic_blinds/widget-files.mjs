import {createHash,randomUUID} from 'node:crypto'
import {mkdir,readFile,rename,rm,writeFile} from 'node:fs/promises'
import {dirname,join} from 'node:path'
import {fileURLToPath} from 'node:url'

const root = dirname(fileURLToPath(import.meta.url))
const moduleName = 'automatic-blinds-cards.js'
const dashboardName = 'dashboard.js'
const resource = '/local/automatic_blinds/'+dashboardName
const bundled = join(root,'web',moduleName)
const integrationFiles = ['__init__.py','manifest.json']

const loader = `const response = await fetch(new URL('./version.json',import.meta.url),{cache:'no-store'})
if (!response.ok) throw new Error('Dashboard assets are unavailable')
const {version} = await response.json()
if (!/^[a-f0-9]{16}$/.test(version)) throw new Error('Invalid dashboard asset version')
await import(new URL('./card-' + version + '.js',import.meta.url).href)
`

function widgetDirectory(home) {
  return join(home,'www','automatic_blinds')
}

async function widgetFiles(home) {
  const bundle = await readFile(bundled)
  const version = createHash('sha256').update(bundle).digest('hex').slice(0,16)
  const directory = widgetDirectory(home)
  return [
    ...await Promise.all(integrationFiles.map(async file => ({
      expected:await readFile(join(root,'custom_components','automatic_blinds',file)),
      target:join(home,'custom_components','automatic_blinds',file),
    }))),
    {expected:bundle,target:join(directory,'card-'+version+'.js')},
    {expected:Buffer.from(JSON.stringify({version})),target:join(directory,'version.json')},
    {expected:Buffer.from(loader),target:join(directory,moduleName)},
    {expected:Buffer.from(loader),target:join(directory,dashboardName)},
  ]
}

export async function widgetStatus(home) {
  const targets = await Promise.all((await widgetFiles(home)).map(async ({expected,target}) => {
    try {
      return {status:(await readFile(target)).equals(expected) ? 'current' : 'outdated'}
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      return {status:'missing'}
    }
  }))
  const state = targets.every(file => file.status === 'current') ? 'current'
    : targets.every(file => file.status === 'missing') ? 'missing' : 'outdated'
  return {state,resource}
}

export async function installWidgets(home) {
  for (const {expected,target} of await widgetFiles(home)) {
    await mkdir(dirname(target),{recursive:true})
    const temporary = target+'.'+randomUUID()+'.tmp'
    try {
      await writeFile(temporary,expected,{flag:'wx'})
      await rename(temporary,target)
    } finally {
      await rm(temporary,{force:true})
    }
  }
  return widgetStatus(home)
}
