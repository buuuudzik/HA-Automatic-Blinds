import {createServer} from 'node:http'
import {chmod,lstat,mkdir,unlink} from 'node:fs/promises'
import {join} from 'node:path'

const send = (response,status,data) => {
  response.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'})
  response.end(JSON.stringify(data))
}

async function body(request) {
  const buffers = []
  let length = 0
  for await (const chunk of request) {
    length += chunk.length
    if (length > 8192) throw new Error('Widget request exceeds 8 KB.')
    buffers.push(chunk)
  }
  return JSON.parse(Buffer.concat(buffers,length))
}

export async function startWidgetBridge(runtime,home) {
  const directory = join(home,'.automatic_blinds')
  const socketPath = join(directory,'cards.sock')
  await mkdir(directory,{recursive:true,mode:0o700})
  try {
    if (!(await lstat(socketPath)).isSocket()) throw new Error('Widget socket path is occupied.')
    await unlink(socketPath)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }

  const server = createServer(async (request,response) => {
    try {
      if (request.method === 'GET' && request.url === '/view') {
        return send(response,200,runtime.widgetView())
      }
      if (request.method === 'POST' && request.url === '/arm') {
        if (runtime.widgetView().enabledId) return send(response,409,{error:'Use the Home Assistant automation switch.'})
        await runtime.arm((await body(request)).armed)
        return send(response,200,runtime.widgetView())
      }
      if (request.method === 'POST' && request.url === '/lock') {
        await runtime.changeLock(await body(request))
        return send(response,200,runtime.widgetView())
      }
      return send(response,404,{error:'Not found.'})
    } catch (error) {
      return send(response,400,{error:error.message})
    }
  })

  await new Promise((resolve,reject) => {
    server.once('error',reject)
    server.listen(socketPath,() => {server.off('error',reject);resolve()})
  })
  try {
    await chmod(socketPath,0o600)
  } catch (error) {
    server.close()
    throw error
  }
  return server
}
