import {randomUUID} from 'node:crypto'
import {lstat, open, readFile, rename, rm} from 'node:fs/promises'
import {isMap, parseDocument} from 'yaml'

const integration = 'automatic_blinds'
export const integrationEntry = '# Exposes Automatic Blinds status and controls to Home Assistant dashboard cards over WebSocket.\nautomatic_blinds:'

function configurationDocument(source) {
  const document = parseDocument(source,{version:'1.1'})
  if (document.errors.length) throw new Error('Unable to parse configuration.yaml.')
  if (document.contents && (!isMap(document.contents) || document.contents.tag)) {
    throw new Error('configuration.yaml does not contain a direct mapping.')
  }
  return document
}

export async function integrationConfigStatus(path) {
  const source = await readFile(path,'utf8')
  return {configured:configurationDocument(source).has(integration)}
}

export async function enableIntegrationConfig(path) {
  const info = await lstat(path)
  if (!info.isFile()) throw new Error('configuration.yaml is not a regular file.')
  const source = await readFile(path,'utf8')
  const document = configurationDocument(source)
  if (document.has(integration)) return {configured:true, changed:false}
  if (document.contents?.flow || document.contents?.items.some(({key}) => key?.source === '<<')) {
    throw new Error('Add the integration entry manually. This configuration.yaml uses a layout that requires manual editing.')
  }
  const end = source.search(/^\.\.\.[ \t]*(?:#.*)?\r?$/m)
  const before = end === -1 ? source : source.slice(0,end)
  const after = end === -1 ? '' : source.slice(end)
  const newline = source.includes('\r\n') ? '\r\n' : '\n'
  const separator = !before || before === '\uFEFF' ? '' : before.endsWith(newline) ? newline : newline.repeat(2)
  const updated = before + separator + integrationEntry.replaceAll('\n',newline) + newline + after
  const updatedDocument = configurationDocument(updated)
  if (!updatedDocument.has(integration)) throw new Error('Unable to add a top-level entry to configuration.yaml.')

  const temporary = path + '.automatic-blinds-' + randomUUID() + '.tmp'
  const file = await open(temporary,'wx',0o600)
  try {
    try {
      await file.writeFile(updated)
      const owner = await file.stat()
      if (owner.uid !== info.uid || owner.gid !== info.gid) await file.chown(info.uid,info.gid)
      await file.chmod(info.mode & 0o777)
      await file.sync()
    } finally { await file.close() }
    const current = await lstat(path)
    if (current.ino !== info.ino || !current.isFile() || await readFile(path,'utf8') !== source) {
      throw new Error('configuration.yaml changed during the write. Try again.')
    }
    await rename(temporary,path)
  } finally { await rm(temporary,{force:true}) }
  return {configured:true, changed:true}
}
