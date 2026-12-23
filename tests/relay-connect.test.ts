import assert from 'node:assert/strict'
import http from 'node:http'
import net from 'node:net'
import { test } from 'node:test'
import { createRelayProxy } from '../src/relay/proxy.js'

test('relay 本地代理 CONNECT：HTTPS/WebSocket 隧道经白名单应用走 SOCKS 上游', async () => {
  const target = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' })
    res.end('connect-target-ok')
  })
  await new Promise<void>((resolve) => target.listen(0, '127.0.0.1', resolve))
  const targetPort = (target.address() as net.AddressInfo).port
  let socksUsed = 0
  const socks = net.createServer((client) => {
    let buf = Buffer.alloc(0)
    let phase: 'greet' | 'req' = 'greet'
    let connected = false
    client.on('data', (chunk: Buffer) => {
      if (connected) return
      buf = Buffer.concat([buf, chunk])
      if (phase === 'greet') {
        if (buf.length < 3) return
        assert.equal(buf[0], 5)
        buf = buf.subarray(3)
        phase = 'req'
        client.write(Buffer.from([5, 0]))
      }
      if (phase === 'req' && buf.length >= 4) {
        const atyp = buf[3]
        let need = 0
        if (atyp === 1) need = 4 + 4 + 2
        else if (atyp === 3) {
          if (buf.length < 5) return
          need = 4 + 1 + buf[4]! + 2
        } else if (atyp === 4) need = 4 + 16 + 2
        if (buf.length < need) return
        connected = true
        socksUsed += 1
        client.removeAllListeners('data')
        const upstream = net.connect(targetPort, '127.0.0.1', () => {
          client.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 80]))
          client.pipe(upstream)
          upstream.pipe(client)
        })
        upstream.on('error', () => client.destroy())
      }
    })
  })
  await new Promise<void>((resolve) => socks.listen(0, '127.0.0.1', resolve))
  const socksPort = (socks.address() as net.AddressInfo).port
  const proxy = createRelayProxy({
    port: 0,
    upstreamPort: socksPort,
    getConfig: () => ({ enabled: true, apps: ['msedge.exe'], domains: ['google.com'] }),
    lookupProcess: async () => 'msedge.exe',
  })
  await proxy.start()
  try {
    const response = await new Promise<string>((resolve, reject) => {
      const socket = net.connect(proxy.port, '127.0.0.1', () => {
        socket.write('CONNECT www.google.com:443 HTTP/1.1\r\nHost: www.google.com:443\r\n\r\n')
      })
      let phase = 0
      let text = ''
      const timer = setTimeout(() => reject(new Error('CONNECT 超时')), 5000)
      socket.on('data', (chunk: Buffer) => {
        text += chunk.toString('utf8')
        if (phase === 0 && text.includes('200 Connection Established')) {
          phase = 1
          text = ''
          socket.write('GET /x HTTP/1.1\r\nHost: www.google.com\r\nConnection: close\r\n\r\n')
        } else if (phase === 1 && text.includes('connect-target-ok')) {
          clearTimeout(timer)
          socket.destroy()
          resolve(text)
        }
      })
      socket.on('error', (error) => {
        clearTimeout(timer)
        reject(error)
      })
    })
    assert.match(response, /connect-target-ok/)
    assert.equal(socksUsed, 1)
  } finally {
    await proxy.stop()
    await new Promise<void>((resolve) => socks.close(() => resolve()))
    await new Promise<void>((resolve) => target.close(() => resolve()))
  }
})
