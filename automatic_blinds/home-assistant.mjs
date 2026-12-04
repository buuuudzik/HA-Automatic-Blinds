export function createHomeAssistant({token, core = 'http://supervisor/core', Socket = globalThis.WebSocket}) {
  const base = new URL(core.endsWith('/') ? core : core + '/')
  const websocketUrl = new URL('websocket', base)
  websocketUrl.protocol = base.protocol === 'https:' ? 'wss:' : 'ws:'

  let liveCall
  return {
    call(type, data) {
      if (!liveCall) throw new Error('Home Assistant is disconnected')
      return liveCall(type,data)
    },
    connect({snapshot, event, connection}) {
      if (!token || !Socket) {
        connection(false, 'Home Assistant is disconnected')
        return () => {}
      }
      let socket, retry, watchdog, stopped = false
      let delay = 1000

      function connect() {
        let sequence = 0
        let live = false
        let handlers = new Map()
        let buffer = []
        const current = socket = new Socket(websocketUrl.href)
        const send = msg => current.send(JSON.stringify(msg))
        function call(type, data) {
          const id = ++sequence
          return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
              handlers.delete(id)
              reject(new Error('Home Assistant: timeout'))
            }, 8000)
            handlers.set(id, {
              resolve(value) {clearTimeout(timer);resolve(value)},
              reject(error) {clearTimeout(timer);reject(error)},
            })
            try {send({id, type, ...data})} catch (error) {
              handlers.get(id).reject(error)
              handlers.delete(id)
            }
          })
        }
        watchdog = setTimeout(() => current.close(), 12000)
        async function initialize() {
          try {
            await call('subscribe_events', {event_type:'state_changed'})
            const [states, config] = await Promise.all([call('get_states'), call('get_config')])
            if (stopped || current !== socket || current.readyState !== 1) return
            clearTimeout(watchdog)
            delay = 1000
            liveCall = call
            snapshot(states, config.time_zone, config)
            live = true
            for (const queued of buffer) event(queued)
            buffer = []
          } catch (error) {
            if (!stopped && current === socket) {
              connection(false, error.message)
              current.close()
            }
          }
        }
        current.addEventListener('message', ({data}) => {
          if (stopped || current !== socket) return
          let msg
          try { msg = JSON.parse(data) } catch { current.close(); return }
          if (msg.type === 'auth_required') send({type:'auth', access_token:token})
          else if (msg.type === 'auth_ok') void initialize()
          else if (msg.type === 'auth_invalid') {
            connection(false, 'Home Assistant rejected authentication')
            current.close()
          } else if (msg.type === 'result') {
            const handler = handlers.get(msg.id)
            if (!handler) return
            handlers.delete(msg.id)
            if (msg.success) handler.resolve(msg.result)
            else handler.reject(new Error('Home Assistant: ' + (msg.error?.message ?? 'WebSocket error')))
          } else if (msg.type === 'event') {
            if (live) event(msg.event)
            else if (buffer.length < 5000) buffer.push(msg.event)
            else current.close()
          }
        })
        current.addEventListener('error', () => current.close())
        current.addEventListener('close', () => {
          clearTimeout(watchdog)
          for (const {reject} of handlers.values()) reject(new Error('Home Assistant connection closed'))
          handlers.clear()
          if (stopped || current !== socket) return
          liveCall = undefined
          connection(false, 'Home Assistant connection interrupted')
          retry = setTimeout(connect, delay)
          delay = Math.min(delay * 2, 30000)
        }, {once:true})
      }

      connect()
      return () => {
        stopped = true
        liveCall = undefined
        clearTimeout(retry)
        clearTimeout(watchdog)
        socket?.close()
      }
    },
  }
}
