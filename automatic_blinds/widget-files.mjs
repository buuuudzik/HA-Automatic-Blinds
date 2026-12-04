import {createHash,randomUUID} from 'node:crypto'
import {mkdir,readFile,rename,rm,writeFile} from 'node:fs/promises'
import {dirname,join} from 'node:path'
import {fileURLToPath} from 'node:url'

const root = dirname(fileURLToPath(import.meta.url))
const moduleName = 'automatic-blinds-cards.js'
const resource = '/local/automatic_blinds/'+moduleName
const bundled = join(root,'web',moduleName)
const integrationFiles = ['__init__.py','manifest.json']

function paths(home) {
  return [
    {source:bundled,target:join(home,'www','automatic_blinds',moduleName)},
    ...integrationFiles.map(file => ({
      source:join(root,'custom_components','automatic_blinds',file),
      target:join(home,'custom_components','automatic_blinds',file),
    })),
  ]
}

export async function widgetStatus(home) {
  const targets = await Promise.all(paths(home).map(async ({source,target}) => {
    const expected = await readFile(source)
    try {
      return {expected,status:(await readFile(target)).equals(expected) ? 'current' : 'outdated'}
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      return {expected,status:'missing'}
    }
  }))
  const state = targets.every(file => file.status === 'current') ? 'current'
    : targets.every(file => file.status === 'missing') ? 'missing' : 'outdated'
  const version = createHash('sha256').update(targets[0].expected).digest('hex').slice(0,12)
  return {state,resource:resource+'?v='+version}
}

export async function installWidgets(home) {
  for (const {source,target} of paths(home).reverse()) {
    await mkdir(dirname(target),{recursive:true})
    const temporary = target+'.'+randomUUID()+'.tmp'
    try {
      await writeFile(temporary,await readFile(source),{flag:'wx'})
      await rename(temporary,target)
    } finally {
      await rm(temporary,{force:true})
    }
  }
  return widgetStatus(home)
}
