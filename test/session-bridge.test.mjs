import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { mkdirSync, writeFileSync, readFileSync, existsSync, statSync } from 'node:fs'
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib'
import { tmp } from './helpers.mjs'
import {
  createBridgeHandler, startSessionBridge, mountedPidOf,
} from '../plugins/dshc-tui/lib/session-bridge.js'
import * as sessions from '../packages/core/src/ops/sessions.mjs'

function makeFakeSession(dshHome, id = 'sess-1') {
  const dir = path.join(dshHome, 'sessions', sessions.encodeSegment('/tmp/work'), id)
  mkdirSync(dir, { recursive: true })
  const events = [
    { type: 'session', version: 4, id, createdAt: 1796900000000, cwd: '/tmp/work' },
    { type: 'user/message', seq: 0, time: 1796900000001, data: { content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } } },
  ]
  writeFileSync(path.join(dir, 'session.v4.jsonl.zstd'), zstdCompressSync(Buffer.from(events.map(item => JSON.stringify(item)).join('\n') + '\n')))
  const cacheDir = path.join(dshHome, 'storages', 'session_projcache', 'sessions')
  mkdirSync(cacheDir, { recursive: true })
  writeFileSync(path.join(cacheDir, `${id}.json`), JSON.stringify({
    version: 7,
    record: { identity: { formatVersion: 4, createdAt: 1796900000000, cwd: '/tmp/work' }, rows: { title: { val: '旧标题' } } },
  }))
  return dir
}

function makeServices(overrides = {}) {
  const calls = []
  const detached = []
  const archived = overrides.archived || []
  const pinned = overrides.pinned || []
  const liveSessionsMap = new Map(overrides.live || [])
  const agentsMap = new Map(overrides.agents || [])
  const workspaces = overrides.workspaces || []
  const registry = {
    archivedSessionIds: archived,
    pinnedSessionIds: pinned,
    list: () => workspaces,
    archiveSession: async (id, options) => {
      if (id === 'active-session') {
        const error = new Error('cannot archive: active')
        error.name = 'WorkspaceActiveSessionError'
        error.activity = [{ kind: 'turn' }]
        throw error
      }
      calls.push(['archive', id, options])
      archived.push(id)
    },
    unarchiveSession: async id => {
      calls.push(['unarchive', id])
      const at = archived.indexOf(id)
      if (at >= 0) archived.splice(at, 1)
    },
    pinSession: async id => {
      if (archived.includes(id)) {
        const error = new Error('cannot pin: archived')
        error.name = 'WorkspaceArchivedSessionPinError'
        throw error
      }
      calls.push(['pin', id])
      pinned.unshift(id)
    },
    unpinSession: async id => {
      calls.push(['unpin', id])
      const at = pinned.indexOf(id)
      if (at >= 0) pinned.splice(at, 1)
    },
    delete: async id => {
      calls.push(['delete-workspace', id])
      return id !== 'missing-workspace'
    },
  }
  const sessionsService = {
    get: id => liveSessionsMap.get(id),
    liveEntryFor: session => ({ session }),
    detachEntered: entry => { detached.push(entry.session) },
  }
  const agents = { get: id => agentsMap.get(id) }
  const titles = {
    rename: (session, title) => {
      calls.push(['title-rename', session.id, title])
      return { title, eventSeq: 9 }
    },
  }
  const projectionCache = {
    write: async session => { calls.push(['cache-write', session.id]) },
  }
  const sessionController = {
    rename: async ({ sessionId, title }) => {
      calls.push(['controller-rename', sessionId, title])
      return { title, seq: 8 }
    },
  }
  const services = {
    workspaceRegistry: registry,
    sessions: sessionsService,
    agents,
    sessionTitle: titles,
    sessionProjectionCache: projectionCache,
    sessionController,
    ...overrides.services,
  }
  return { services, calls, detached, registry, archived, pinned }
}

test('桥处理：归档活跃会话映射成 session-active；普通归档成功；固定归档拒绝', async () => {
  const dshHome = path.join(tmp(), '.dsh')
  const { services, calls } = makeServices({ archived: ['archived-1'] })
  const handle = createBridgeHandler({ getService: key => services[key], dshHome, tuiDataDir: tmp() })

  const active = await handle('/archive', { id: 'active-session' })
  assert.equal(active.ok, false)
  assert.equal(active.code, 'session-active')
  assert.deepEqual(active.activity, [{ kind: 'turn' }])

  const archived = await handle('/archive', { id: 'sess-ok', stopActivity: true })
  assert.equal(archived.ok, true, archived.error)
  assert.deepEqual(calls.find(item => item[0] === 'archive'), ['archive', 'sess-ok', { stopActivity: true }])

  const pinnedArchived = await handle('/pin', { id: 'sess-ok', pinned: true })
  assert.equal(pinnedArchived.ok, false)
  assert.equal(pinnedArchived.code, 'archived-pin')
  assert.equal((await handle('/pin', { id: 'archived-1', pinned: true })).ok, false)
  assert.equal((await handle('/restore', { id: 'sess-ok' })).ok, true)
  assert.equal((await handle('/pin', { id: 'sess-ok', pinned: true })).ok, true)
})

test('桥改名：走 sessionController.rename 并写投影缓存', async () => {
  const dshHome = path.join(tmp(), '.dsh')
  const live = { id: 'sess-1' }
  const { services, calls } = makeServices({ live: [['sess-1', live]] })
  const handle = createBridgeHandler({ getService: key => services[key], dshHome, tuiDataDir: tmp() })
  const result = await handle('/rename', { id: 'sess-1', title: ' 新标题 ' })
  assert.equal(result.ok, true, result.error)
  assert.equal(result.title, '新标题')
  assert.equal(result.seq, 8)
  assert.deepEqual(calls.slice(0, 2), [
    ['controller-rename', 'sess-1', '新标题'],
    ['cache-write', 'sess-1'],
  ])
  assert.equal((await handle('/rename', { id: 'sess-1', title: '   ' })).ok, false)
})

test('桥改名：宿主没有 sessionController 时对 live 会话走 sessionTitle.rename', async () => {
  const dshHome = path.join(tmp(), '.dsh')
  const live = { id: 'sess-1' }
  const { services, calls } = makeServices({ live: [['sess-1', live]] })
  delete services.sessionController
  const handle = createBridgeHandler({ getService: key => services[key], dshHome, tuiDataDir: tmp() })
  const result = await handle('/rename', { id: 'sess-1', title: '走 sessionTitle' })
  assert.equal(result.ok, true, result.error)
  assert.equal(result.title, '走 sessionTitle')
  assert.equal(result.seq, 9)
  assert.deepEqual(calls.slice(0, 2), [
    ['title-rename', 'sess-1', '走 sessionTitle'],
    ['cache-write', 'sess-1'],
  ])
})

test('桥删除：拒绝挂载中/运行中；空闲 live 会话脱钩并清记账、目录、缓存', async () => {
  const dshHome = path.join(tmp(), '.dsh')
  const tuiDataDir = path.join(tmp(), 'tui')
  mkdirSync(tuiDataDir, { recursive: true })
  const dir = makeFakeSession(dshHome, 'sess-1')
  const live = { id: 'sess-1' }
  const workspace = {
    id: 'ws-1',
    sessionIds: ['sess-1'],
    detachSession: async id => {
      const at = workspace.sessionIds.indexOf(id)
      if (at >= 0) workspace.sessionIds.splice(at, 1)
    },
  }
  const { services, calls, detached } = makeServices({
    live: [['sess-1', live], ['running-1', { id: 'running-1' }]],
    agents: [['running-1', { status: 'running' }]],
    archived: ['sess-1'],
    pinned: ['sess-1'],
    workspaces: [workspace],
  })
  const handle = createBridgeHandler({ getService: key => services[key], dshHome, tuiDataDir })

  // 挂载账本占用中 → 拒绝
  writeFileSync(path.join(tuiDataDir, 'session-mounts.json'), JSON.stringify({
    version: 1, owners: [{ pid: process.pid, startedAt: Date.now(), sessionIds: ['sess-1'] }],
  }))
  assert.equal(mountedPidOf('sess-1', tuiDataDir), process.pid)
  const mounted = await handle('/remove', { id: 'sess-1' })
  assert.equal(mounted.ok, false)
  assert.equal(mounted.code, 'session-mounted')

  // 换一个未挂载的会话：成功删除并脱钩
  const dir2 = makeFakeSession(dshHome, 'sess-2')
  const live2 = { id: 'sess-2' }
  services.sessions.get = id => (id === 'sess-2' ? live2 : (id === 'running-1' ? { id: 'running-1' } : undefined))
  services.agents.get = id => (id === 'running-1' ? { status: 'running' } : { status: 'idle' })
  services.workspaceRegistry.archivedSessionIds.push('sess-2')
  services.workspaceRegistry.pinnedSessionIds.push('sess-2')
  workspace.sessionIds.push('sess-2')
  const removed = await handle('/remove', { id: 'sess-2' })
  assert.equal(removed.ok, true, removed.error)
  assert.equal(existsSync(dir2), false)
  assert.equal(existsSync(path.join(dshHome, 'storages', 'session_projcache', 'sessions', 'sess-2.json')), false)
  assert.deepEqual(detached.map(session => session.id), ['sess-2'])
  assert.equal(workspace.sessionIds.includes('sess-2'), false)
  assert.equal(services.workspaceRegistry.archivedSessionIds.includes('sess-2'), false)
  assert.equal(services.workspaceRegistry.pinnedSessionIds.includes('sess-2'), false)
  assert.ok(calls.some(item => item[0] === 'unarchive' && item[1] === 'sess-2'))
  assert.ok(calls.some(item => item[0] === 'unpin' && item[1] === 'sess-2'))
  assert.equal(existsSync(dir), true, '另一个会话不受影响')

  // 运行中拒绝删除
  const running = await handle('/remove', { id: 'running-1' })
  assert.equal(running.ok, false)
  assert.equal(running.code, 'session-running')

  // 删除不存在的会话
  const missing = await handle('/remove', { id: 'nope' })
  assert.equal(missing.ok, false)
  assert.equal(missing.code, 'not-found')
})

test('桥 HTTP 服务：握手文件 0600、token 鉴权、/health 与 /rename', async () => {
  const dshHome = path.join(tmp(), '.dsh')
  mkdirSync(path.join(dshHome, 'dshc'), { recursive: true })
  const { services } = makeServices()
  const bridge = await startSessionBridge(
    { get: key => services[key] },
    { dshHome, tuiDataDir: tmp(), profile: 'test', logger: { info() {} } },
  )
  try {
    const handshake = JSON.parse(readFileSync(bridge.handshakeFile, 'utf8'))
    assert.equal(handshake.apiVersion, 1)
    assert.equal(handshake.pid, process.pid)
    assert.equal(handshake.port, bridge.port)
    assert.equal(statSync(bridge.handshakeFile).mode & 0o777, 0o600)
    assert.equal(handshake.token, bridge.token)

    const base = `http://127.0.0.1:${bridge.port}`
    const unauthorized = await fetch(`${base}/health`)
    assert.equal(unauthorized.status, 401)

    const health = await fetch(`${base}/health`, { headers: { 'x-dshc-token': bridge.token } })
    assert.equal(health.status, 200)
    const healthBody = await health.json()
    assert.equal(healthBody.ok, true)
    assert.equal(healthBody.services.workspaceRegistry, true)

    const rename = await fetch(`${base}/rename`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-dshc-token': bridge.token },
      body: JSON.stringify({ id: 'sess-1', title: '通过 HTTP 改名' }),
    })
    const renameBody = await rename.json()
    assert.equal(renameBody.ok, true, renameBody.error)
    assert.equal(renameBody.title, '通过 HTTP 改名')
  } finally {
    await bridge.close()
  }
  assert.equal(existsSync(bridge.handshakeFile), false, '关闭后要清掉握手文件')
})

test('daemon 端到端：优先走官方会话桥；桥关闭后回退冷写 workspace.json', async () => {
  const dshHome = path.join(tmp(), '.dsh')
  makeFakeSession(dshHome, 'sess-1')
  const { services, calls } = makeServices({ archived: [] })
  const bridge = await startSessionBridge(
    { get: key => services[key] },
    { dshHome, tuiDataDir: tmp(), profile: 'test', logger: { info() {} } },
  )
  const scope = { dshHome, env: { DSHC_SKIP_HOST_GUARD: '1' } }
  try {
    const result = await sessions.archive(scope, { id: 'sess-1' })
    assert.equal(result.ok, true, result.error)
    assert.equal(result.mode, 'bridge')
    assert.ok(calls.some(item => item[0] === 'archive' && item[1] === 'sess-1'))
    assert.equal(existsSync(sessions.workspaceFile({ dshHome })), false, '走桥时 daemon 不直接写 workspace.json')
  } finally {
    await bridge.close()
  }
  const cold = await sessions.archive(scope, { id: 'sess-1' })
  assert.equal(cold.ok, true, cold.error)
  assert.equal(cold.mode, 'flag')
  assert.equal(existsSync(sessions.workspaceFile({ dshHome })), true)
  const doc = JSON.parse(readFileSync(sessions.workspaceFile({ dshHome }), 'utf8'))
  assert.deepEqual(doc.global.archivedSessionIds, ['sess-1'])
})

test('daemon 端到端：桥对冷会话改名返回 unsupported 时回退官方 session/title 事件', async () => {
  const dshHome = path.join(tmp(), '.dsh')
  const dir = makeFakeSession(dshHome, 'sess-cold')
  const { services } = makeServices()
  delete services.sessionController
  const bridge = await startSessionBridge(
    { get: key => services[key] },
    { dshHome, tuiDataDir: tmp(), profile: 'test', logger: { info() {} } },
  )
  const scope = { dshHome, env: { DSHC_SKIP_HOST_GUARD: '1' } }
  try {
    const result = await sessions.rename(scope, { id: 'sess-cold', title: '冷改标题' })
    assert.equal(result.ok, true, result.error)
    assert.equal(result.mode, 'event')
    const raw = zstdDecompressSync(readFileSync(path.join(dir, 'session.v4.jsonl.zstd'))).toString('utf8')
    const events = raw.split('\n').filter(Boolean).map(line => JSON.parse(line))
    assert.equal(events.at(-1).type, 'session/title')
    assert.equal(events.at(-1).data.title, '冷改标题')
    const cache = JSON.parse(readFileSync(path.join(dshHome, 'storages', 'session_projcache', 'sessions', 'sess-cold.json'), 'utf8'))
    assert.equal(cache.record.rows.title.val, '冷改标题')
  } finally {
    await bridge.close()
  }
})
