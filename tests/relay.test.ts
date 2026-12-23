import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import { buildPac, createRelayProxy, matchesApp, matchesDomain } from '../src/relay/proxy.js'
import { parseRelayPatch, relayHandlers, RELAY_CONFIG_ROUTE, RELAY_STATUS_ROUTE, RELAY_TOGGLE_ROUTE } from '../src/relay/routes.js'
import { createRelayService, type RelayPatch, type RelayService } from '../src/relay/service.js'
import { loadRelayConfig, normalizeList, saveRelayConfig } from '../src/relay/store.js'
import type { RelayStatus, RelaySystemProxySnapshot } from '../src/relay/types.js'
import type { RelayUpstream } from '../src/relay/upstream.js'

test('relay 域名/应用匹配：精确、后缀、通配与大小写', () => {
  assert.equal(matchesDomain('gemini.google.com', ['*.google.com']), true)
  assert.equal(matchesDomain('google.com', ['google.com']), true)
  assert.equal(matchesDomain('a.b.google.com', ['google.com']), true)
  assert.equal(matchesDomain('notgoogle.com', ['google.com']), false)
  assert.equal(matchesDomain('anything.example', ['*']), true)
  assert.equal(matchesDomain('api.openai.com', ['.openai.com']), true)
  assert.equal(matchesApp('Codex.EXE', ['codex']), true)
  assert.equal(matchesApp('C:\\Program Files\\Codex\\codex.exe', ['codex.exe']), true)
  assert.equal(matchesApp('node.exe', ['Codex.exe']), false)
  assert.equal(matchesApp('anything.exe', ['*']), true)
  assert.equal(matchesApp('', ['node.exe']), false)
})

test('relay 白名单规整/存储：去重、小写、容忍逗号换行与脏项', () => {
  assert.deepEqual(normalizeList('Codex.exe, node.exe\ncodex.exe  bad@app!', 'apps'), ['codex.exe', 'node.exe'])
  assert.deepEqual(normalizeList('https://Gemini.Google.com/app, *.openai.com\napi.x.ai', 'domains'), ['gemini.google.com', '*.openai.com', 'api.x.ai'])
  const home = mkdtempSync(path.join(os.tmpdir(), 'drc-relay-store-'))
  try {
    assert.deepEqual(loadRelayConfig(home), { enabled: false, apps: [], domains: [] })
    saveRelayConfig(home, { enabled: true, apps: ['codex.exe'], domains: ['*.google.com'] })
    assert.deepEqual(loadRelayConfig(home), { enabled: true, apps: ['codex.exe'], domains: ['*.google.com'] })
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('relay PAC：只把白名单域名指到本机代理，其余 DIRECT', () => {
  const pac = buildPac(17891, ['*.google.com', 'api.openai.com'])
  assert.match(pac, /PROXY 127\.0\.0\.1:17891; DIRECT/)
  assert.match(pac, /"google\.com","api\.openai\.com"/)
  assert.match(pac, /"DIRECT"/)
  assert.doesNotMatch(buildPac(17891, ['*']), /var rules/)
})

test('relay service：开关/保存白名单/系统 PAC 备份/停用恢复', async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'drc-relay-svc-'))
  const applied: string[] = []
  const restored: RelaySystemProxySnapshot[] = []
  let upstreamStopped = 0
  const previous: RelaySystemProxySnapshot = { AutoConfigURL: '', ProxyEnable: 0, ProxyServer: '', ProxyOverride: '' }
  const systemProxy = {
    supported: () => true,
    read: async () => ({ ...previous }),
    applyPac: async (url: string) => {
      applied.push(url)
    },
    restore: async (snapshot: RelaySystemProxySnapshot) => {
      restored.push(snapshot)
    },
  }
  const upstream: RelayUpstream = {
    ensure: async () => ({ ready: true }),
    ready: async () => true,
    stop: () => {
      upstreamStopped += 1
    },
    view: () => ({ ready: true, host: '43.155.215.3', port: 17890, keyFile: 'x' }),
  }
  const service = createRelayService({ dshHome: home, proxyPort: 0, upstreamPort: 0, systemProxy, upstream })
  try {
    const initial = await service.getStatus()
    assert.equal(initial.enabled, false)
    assert.equal(initial.running, false)
    assert.equal(applied.length, 0)
    const on = await service.updateConfig({ enabled: true, apps: 'Codex.exe\nnode.exe', domains: '*.google.com\napi.openai.com' })
    assert.equal(on.enabled, true)
    assert.equal(on.running, true)
    assert.deepEqual(on.apps, ['codex.exe', 'node.exe'])
    assert.deepEqual(on.domains, ['*.google.com', 'api.openai.com'])
    assert.equal(on.systemProxy.applied, true)
    assert.equal(applied.length, 1)
    assert.match(applied[0]!, /http:\/\/127\.0\.0\.1:\d+\/proxy\.pac\?v=\d+/)
    const backupFile = path.join(home, 'storages', 'dsh-remote-dafeiyu', 'relay-system-proxy.json')
    assert.equal(existsSync(backupFile), true)
    const saved = await service.updateConfig({ domains: 'api.x.ai' })
    assert.deepEqual(saved.domains, ['api.x.ai'])
    assert.equal(applied.length, 2)
    const res = await fetch('http://127.0.0.1:' + String(saved.proxyPort) + '/proxy.pac')
    assert.equal(res.status, 200)
    assert.match(res.headers.get('content-type') ?? '', /proxy-autoconfig/)
    assert.match(await res.text(), /api\.x\.ai/)
    const off = await service.toggle()
    assert.equal(off.enabled, false)
    assert.equal(off.running, false)
    assert.equal(restored.length, 1)
    assert.deepEqual(restored[0], previous)
    assert.equal(existsSync(backupFile), false)
    assert.ok(upstreamStopped >= 1)
  } finally {
    await service.stop()
    rmSync(home, { recursive: true, force: true })
  }
})

test('relay 本地代理：应用命中走 SOCKS 上游，未命中直连', async () => {
  let socksHits = 0
  let targetHits = 0
  const target = http.createServer((_req, res) => {
    targetHits += 1
    res.writeHead(200, { 'content-type': 'text/plain' })
    res.end('relay-target-ok')
  })
  await new Promise<void>((resolve) => target.listen(0, '127.0.0.1', resolve))
  const targetPort = (target.address() as net.AddressInfo).port
  // 极简 SOCKS5 上游：接受无认证握手 + CONNECT，忽略目标地址，直连本地 target。
  const socks = net.createServer((client) => {
    let buf = Buffer.alloc(0)
    let phase: 'greet' | 'req' = 'greet'
    client.on('data', (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk])
      if (phase === 'greet' && buf.length >= 2) {
        if (buf[0] !== 5) return client.destroy()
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
        buf = buf.subarray(need)
        phase = 'greet'
        socksHits += 1
        const upstream = net.connect(targetPort, '127.0.0.1', () => {
          client.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 80]))
          if (buf.length > 0) upstream.write(buf)
          buf = Buffer.alloc(0)
          client.pipe(upstream)
          upstream.pipe(client)
        })
        upstream.on('error', () => client.destroy())
        client.removeAllListeners('data')
      }
    })
  })
  await new Promise<void>((resolve) => socks.listen(0, '127.0.0.1', resolve))
  const socksPort = (socks.address() as net.AddressInfo).port
  let currentProcess = 'Codex.exe'
  const proxy = createRelayProxy({
    port: 0,
    upstreamPort: socksPort,
    getConfig: () => ({ enabled: true, apps: ['codex.exe'], domains: ['127.0.0.1'] }),
    lookupProcess: async () => currentProcess,
  })
  await proxy.start()
  const getViaProxy = async (): Promise<string> =>
    new Promise((resolve, reject) => {
      const req = http.request(
        { host: '127.0.0.1', port: proxy.port, method: 'GET', path: 'http://127.0.0.1:' + String(targetPort) + '/x', headers: { host: '127.0.0.1:' + String(targetPort) } },
        (res) => {
          const chunks: Buffer[] = []
          res.on('data', (c: Buffer) => chunks.push(c))
          res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
        },
      )
      req.on('error', reject)
      req.end()
    })
  try {
    const viaRelay = await getViaProxy()
    assert.equal(viaRelay, 'relay-target-ok')
    assert.equal(socksHits, 1)
    currentProcess = 'notepad.exe'
    const direct = await getViaProxy()
    assert.equal(direct, 'relay-target-ok')
    assert.equal(socksHits, 1, '应用不在白名单时不应走 SOCKS 上游')
    assert.equal(targetHits, 2)
  } finally {
    await proxy.stop()
    await new Promise<void>((resolve) => socks.close(() => resolve()))
    await new Promise<void>((resolve) => target.close(() => resolve()))
  }
})

function fakeResponse(): { response: http.ServerResponse; result: () => { status?: number; body?: unknown } } {
  let status: number | undefined
  let raw = ''
  const response = {
    writeHead(code: number) {
      status = code
      return response
    },
    end(body?: unknown) {
      if (body !== undefined) raw = String(body)
      return response
    },
  } as unknown as http.ServerResponse
  return { response, result: () => ({ status, body: raw === '' ? undefined : JSON.parse(raw) }) }
}

test('relay 路由：回环+Origin+写路由 x-drc-pair 守卫与 config/toggle/status', async () => {
  const calls: string[] = []
  const status: RelayStatus = {
    ok: true, enabled: false, running: false, proxyPort: 17891, proxyUrl: 'http://127.0.0.1:17891', pacUrl: 'http://127.0.0.1:17891/proxy.pac',
    apps: [], domains: [], upstream: { ready: false, host: 'h', port: 17890, keyFile: 'k' }, systemProxy: { supported: true, applied: false },
  }
  const service: RelayService = {
    start: async () => undefined,
    stop: async () => undefined,
    getStatus: async () => ({ ...status, enabled: calls.includes('on') }),
    updateConfig: async (patch: RelayPatch) => {
      calls.push(patch.enabled ? 'on' : patch.enabled === false ? 'off' : 'patch')
      if (patch.domains !== undefined) status.domains = normalizeList(patch.domains, 'domains')
      if (patch.enabled !== undefined) status.enabled = patch.enabled
      return { ...status }
    },
    toggle: async () => {
      calls.push('toggle')
      return { ...status, enabled: !status.enabled }
    },
  }
  const handlers = relayHandlers({ service })
  assert.deepEqual(handlers.map((h) => h.path), [RELAY_STATUS_ROUTE, RELAY_CONFIG_ROUTE, RELAY_TOGGLE_ROUTE])
  const broadcast = (method: string, url: string, headers: Record<string, string>, body?: unknown) => {
    const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]) as unknown as http.IncomingMessage
    req.method = method
    req.url = url
    req.headers = headers
    const fake = fakeResponse()
    return { req, fake }
  }
  // 非回环 Host 拒绝
  const badHost = broadcast('GET', RELAY_STATUS_ROUTE, { host: 'evil.example.com' })
  await handlers[0]!.handler(badHost.req, badHost.fake.response)
  assert.equal(badHost.fake.result().status, 403)
  // Origin 非回环拒绝
  const badOrigin = broadcast('GET', RELAY_STATUS_ROUTE, { host: '127.0.0.1:49176', origin: 'https://evil.example.com' })
  await handlers[0]!.handler(badOrigin.req, badOrigin.fake.response)
  assert.equal(badOrigin.fake.result().status, 403)
  // GET 状态
  const okGet = broadcast('GET', RELAY_STATUS_ROUTE, { host: '127.0.0.1:49176' })
  await handlers[0]!.handler(okGet.req, okGet.fake.response)
  assert.equal(okGet.fake.result().status, 200)
  // 写路由缺 x-drc-pair
  const noPair = broadcast('POST', RELAY_CONFIG_ROUTE, { host: '127.0.0.1:49176' }, { enabled: true })
  await handlers[1]!.handler(noPair.req, noPair.fake.response)
  assert.equal(noPair.fake.result().status, 403)
  assert.match(String((noPair.fake.result().body as Record<string, unknown>).error), /x-drc-pair/)
  // 非法 body
  assert.equal(parseRelayPatch({ enabled: 'yes' }).error?.includes('enabled'), true)
  assert.equal(parseRelayPatch({}).error?.includes('没有可更新'), true)
  // 正常保存 domains
  const save = broadcast('POST', RELAY_CONFIG_ROUTE, { host: '127.0.0.1:49176', 'x-drc-pair': '1' }, { domains: 'API.X.AI' })
  await handlers[1]!.handler(save.req, save.fake.response)
  assert.equal(save.fake.result().status, 200)
  assert.deepEqual((save.fake.result().body as Record<string, unknown>).domains, ['api.x.ai'])
  // 头像菜单 toggle
  const toggle = broadcast('POST', RELAY_TOGGLE_ROUTE, { host: '127.0.0.1:49176', 'x-drc-pair': '1' }, {})
  await handlers[2]!.handler(toggle.req, toggle.fake.response)
  assert.equal(toggle.fake.result().status, 200)
  assert.equal((toggle.fake.result().body as Record<string, unknown>).enabled, true)
  assert.ok(calls.includes('toggle'))
})
