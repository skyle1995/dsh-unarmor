import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { chmodSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib'
import { tmp } from './helpers.mjs'
import * as sessions from '../packages/core/src/ops/sessions.mjs'

test('isHostProcess：终端直接 `dsh web` 起的宿主也要认出来（否则冷写闸门失效）', () => {
  // 认
  for (const line of [
    'node /opt/homebrew/bin/dsh web',                        // 终端手动起的（之前的缺口）
    'dsh web',
    'node /opt/homebrew/bin/dsh --profile web --no-open --port 3080',   // 面板起的
    'dsh-tui',
    'node /opt/homebrew/lib/node_modules/@deepseek-harness-tui/dsh-tui/bin/dsh-tui.js',
    'node /x/host-entry.js --profile dsh-tui',
  ]) assert.equal(sessions.isHostProcess(line), true, '应识别为宿主：' + line)
  // 不认：一次性任务、守护进程、CLI、旁边看着的进程
  for (const line of [
    'dsh headless "任务"',
    'node /Users/mac/work/projects/Nodejs/dsh-unarmor/packages/daemon/src/index.mjs --port 7788',
    'node /Users/mac/.local/bin/dsh-quota-border-watch.mjs',
    'node /x/packages/cli/bin/dshc.mjs posture show profile=web',
    'grep dsh web',
    '',
  ]) assert.equal(sessions.isHostProcess(line), false, '不应识别为宿主：' + line)
})

test('冷写闸门：终端直接 dsh web 在跑又没桥 → archive 被拒；force 才放行且带警告（之前的缺口）', async () => {
  const dshHome = path.join(tmp(), '.dsh')
  makeSession({ dshHome })
  writeWorkspace(dshHome, {
    workspaces: { ws: { path: '/tmp/work', title: '工作区', sessionIds: ['session-abc'] } },
    pinned: ['session-abc'],
  })
  // 假 ps：只报一条"终端手动起的 dsh web"（不带 --profile，老逻辑认不出）
  const bin = tmp('dshc-ps-')
  const ps = path.join(bin, 'ps')
  writeFileSync(ps, '#!/bin/sh\necho "node /opt/homebrew/bin/dsh web"\n')
  chmodSync(ps, 0o755)
  const env = { DSHC_DISABLE_BRIDGE: '1', PATH: bin + path.delimiter + process.env.PATH }   // 故意不设 DSHC_SKIP_HOST_GUARD
  const refused = await sessions.archive({ dshHome, env }, { id: 'session-abc' })
  assert.equal(refused.ok, false)
  assert.equal(refused.code, 'host-running-no-bridge')
  assert.match(refused.error, /Web GUI/, 'web 会话应指引用户去 Web GUI 操作，而不是只说重启 dsh-tui')
  assert.equal(listOf(dshHome).sessions.find(row => row.id === 'session-abc').archived, false, '没被闸门放行，不该写')
  const forced = await sessions.archive({ dshHome, env }, { id: 'session-abc', force: true })
  assert.equal(forced.ok, true, forced.error)
  assert.ok(forced.warning, 'force 放行要带覆盖风险警告')
})

/** 测试里没有 dsh 在跑，但本机可能有——统一用 env 跳过闸门与占用探测。 */
const env = extra => ({ DSHC_SKIP_HOST_GUARD: '1', DSHC_DISABLE_BRIDGE: '1', ...extra })
const ctx = (dshHome, extra = {}) => ({ dshHome, env: env(extra) })
const listOf = (dshHome, extra = {}) => sessions.list({ dshHome, env: env(extra) })

/** 造一条真会话：zstd 压缩的 JSONL + 官方形状的投影缓存。 */
function makeSession({ dshHome, cwd = '/tmp/work', id = 'session-abc', title = '测试会话', turns = 2, blank = false, lastPromptAt = 1796900000003, eventsExtra = [] }) {
  const slug = sessions.encodeSegment(cwd)
  const dir = path.join(dshHome, 'sessions', slug, id)
  mkdirSync(dir, { recursive: true })
  const events = [
    { type: 'session', version: 4, id, createdAt: 1796900000000, cwd },
    { type: 'user/message', seq: 0, time: 1796900000001, data: { content: [{ type: 'text', text: '帮我看看这个' }], source: { kind: 'user' } } },
    { type: 'user/message', seq: 1, time: 1796900000002, data: { content: [{ type: 'text', text: '<system-reminder>噪声</system-reminder>' }], source: { kind: 'system' } } },
    { type: 'assistant/attempt', seq: 2, time: 1796900000003, data: { stream: [{ type: 'chunk', chunk: { text: '好的，我看下' } }] } },
    { type: 'session/title', seq: 3, time: 1796900000004, data: { title, messageSeqs: [], source: { kind: 'user' } } },
    ...eventsExtra,
  ]
  writeFileSync(path.join(dir, 'session.v4.jsonl.zstd'), zstdCompressSync(Buffer.from(events.map(item => JSON.stringify(item)).join('\n') + '\n')))
  const cacheDir = path.join(dshHome, 'storages', 'session_projcache', 'sessions')
  mkdirSync(cacheDir, { recursive: true })
  writeFileSync(path.join(cacheDir, `${id}.json`), JSON.stringify({
    version: 7,
    record: {
      identity: { formatVersion: 4, createdAt: 1796900000000, cwd, isSeeded: false, inheritedEventCount: 0 },
      rows: {
        title: { ver: 1, seq: 3, val: title },
        turnBoundary: { ver: 2, seq: 3, val: { lastTurn: turns } },
        sessionListMetadata: { ver: 1, seq: 3, val: { blank, lastPromptAt: blank ? null : lastPromptAt } },
      },
    },
  }))
  return dir
}

/** 写官方形状的 workspace.json。 */
function writeWorkspace(dshHome, { workspaces = {}, archived = [], pinned = [] } = {}) {
  const file = sessions.workspaceFile({ dshHome })
  mkdirSync(path.dirname(file), { recursive: true })
  const ids = Object.keys(workspaces)
  writeFileSync(file, JSON.stringify({
    unit: { name: 'workspace', version: 2 },
    global: { initialized: true, workspaceIds: ids, archivedSessionIds: archived, pinnedSessionIds: pinned },
    tables: { workspaces },
  }, null, 2))
  return file
}

function decodeEvents(dir) {
  const raw = zstdDecompressSync(readFileSync(path.join(dir, 'session.v4.jsonl.zstd'))).toString('utf8')
  return raw.split('\n').filter(Boolean).map(line => JSON.parse(line))
}

test('会话列表：按官方投影缓存给出标题、目录、轮数、blank；系统注入不算用户消息', () => {
  const dshHome = path.join(tmp(), '.dsh')
  makeSession({ dshHome })
  const result = listOf(dshHome)
  assert.equal(result.total, 1)
  const row = result.sessions[0]
  assert.equal(row.id, 'session-abc')
  assert.equal(row.cwd, '/tmp/work')
  assert.equal(row.title, '测试会话')
  assert.equal(row.turns, 2)
  assert.equal(row.blank, false)
  assert.equal(row.archived, false)
  assert.equal(row.unregistered, true)

  const detail = sessions.read({ dshHome }, { id: 'session-abc' })
  assert.equal(detail.ok, true)
  assert.deepEqual(detail.messages.map(item => item.role), ['user', 'assistant'], '只留真人和助手')
})

test('空白会话：从官方 blank 投影识别，不靠 0 轮猜测覆盖真实标记', () => {
  const dshHome = path.join(tmp(), '.dsh')
  makeSession({ dshHome, id: 'blank-a', title: '', turns: 0, blank: true, lastPromptAt: 0 })
  makeSession({ dshHome, id: 'round-zero-real', title: '还没回复', turns: 0, blank: false, lastPromptAt: 1796900000003 })
  const rows = new Map(listOf(dshHome).sessions.map(row => [row.id, row]))
  assert.equal(rows.get('blank-a').blank, true)
  assert.equal(rows.get('round-zero-real').blank, false)
})

test('改名：追加官方 session/title 事件并同步投影缓存，不再写私有覆盖表', async () => {
  const dshHome = path.join(tmp(), '.dsh')
  const dir = makeSession({ dshHome })
  const renamed = await sessions.rename(ctx(dshHome), { id: 'session-abc', title: '新标题' })
  assert.equal(renamed.ok, true, renamed.error)
  assert.equal(renamed.mode, 'event')
  assert.equal(existsSync(sessions.metaFile({ dshHome })), false, '不再创建 dshc 自己的改名表')

  const events = decodeEvents(dir)
  const titleEvent = events.at(-1)
  assert.equal(titleEvent.type, 'session/title')
  assert.equal(titleEvent.seq, 4)
  assert.equal(titleEvent.data.title, '新标题')
  assert.equal(titleEvent.data.source.kind, 'user')
  const cache = JSON.parse(readFileSync(path.join(dshHome, 'storages', 'session_projcache', 'sessions', 'session-abc.json'), 'utf8'))
  assert.equal(cache.record.rows.title.val, '新标题')
  assert.equal(cache.record.rows.title.seq, 4)
  assert.equal(listOf(dshHome).sessions[0].title, '新标题')
})

test('ID 精确匹配：session-abc 与 abc 不混为同一条', async () => {
  const dshHome = path.join(tmp(), '.dsh')
  makeSession({ dshHome, id: 'session-abc', cwd: '/tmp/a' })
  makeSession({ dshHome, id: 'abc', cwd: '/tmp/b' })
  writeWorkspace(dshHome, {
    workspaces: { ws: { path: '/tmp/b', title: 'b', sessionIds: ['abc'] } },
    archived: ['session-abc'],
  })
  const rows = new Map(listOf(dshHome).sessions.map(row => [row.id, row]))
  assert.equal(rows.get('abc').archived, false)
  assert.equal(rows.get('abc').workspace?.id, 'ws')
  assert.equal(rows.get('session-abc').archived, true)
  assert.equal(rows.get('session-abc').workspace, null)
})

test('归档/还原：官方语义只改 archivedSessionIds，保留工作区槽位并取消固定', async () => {
  const dshHome = path.join(tmp(), '.dsh')
  const dir = makeSession({ dshHome })
  const file = writeWorkspace(dshHome, {
    workspaces: { ws: { path: '/tmp/work', title: '工作区', sessionIds: ['session-abc'] } },
    pinned: ['session-abc'],
  })

  const archived = await sessions.archive(ctx(dshHome), { id: 'session-abc' })
  assert.equal(archived.ok, true, archived.error)
  assert.equal(archived.mode, 'flag')
  assert.equal(existsSync(dir), true, '归档不动文件')
  const afterArchive = JSON.parse(readFileSync(file, 'utf8'))
  assert.deepEqual(afterArchive.global.archivedSessionIds, ['session-abc'])
  assert.deepEqual(afterArchive.global.pinnedSessionIds, [], '归档自动取消固定')
  assert.deepEqual(afterArchive.tables.workspaces.ws.sessionIds, ['session-abc'], '保留工作区槽位')
  const listed = listOf(dshHome)
  assert.equal(listed.sessions[0].archived, true)
  assert.equal(listed.active, 0)

  const restored = await sessions.restore(ctx(dshHome), { id: 'session-abc' })
  assert.equal(restored.ok, true, restored.error)
  assert.equal(existsSync(dir), true)
  assert.equal(listOf(dshHome).archived, 0)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).tables.workspaces.ws.sessionIds, ['session-abc'])
})

test('固定 / 取消固定走官方 pinnedSessionIds；归档的会话不能固定', async () => {
  const dshHome = path.join(tmp(), '.dsh')
  makeSession({ dshHome })
  writeWorkspace(dshHome, { archived: ['session-abc'] })
  const refused = await sessions.pin(ctx(dshHome), { id: 'session-abc', pinned: true })
  assert.equal(refused.ok, false)
  assert.match(refused.error, /归档/)

  await sessions.restore(ctx(dshHome), { id: 'session-abc' })
  const pinned = await sessions.pin(ctx(dshHome), { id: 'session-abc', pinned: true })
  assert.equal(pinned.ok, true, pinned.error)
  const doc = JSON.parse(readFileSync(sessions.workspaceFile({ dshHome }), 'utf8'))
  assert.deepEqual(doc.global.pinnedSessionIds, ['session-abc'])
  assert.equal(listOf(dshHome).sessions[0].pinned, true)
})

test('删除：清目录 + 投影缓存 + 官方归档/固定/工作区记账，不留悬空 id', async () => {
  const dshHome = path.join(tmp(), '.dsh')
  const dir = makeSession({ dshHome })
  const file = writeWorkspace(dshHome, {
    workspaces: {
      ws: { path: '/tmp/work', title: '工作区', sessionIds: ['session-abc', 'keep'] },
      other: { path: '/tmp/other', title: '其它', sessionIds: ['session-abc'] },
    },
    archived: ['session-abc', 'missing-999'],
    pinned: ['session-abc'],
  })

  const removed = await sessions.remove(ctx(dshHome), { id: 'session-abc' })
  assert.equal(removed.ok, true, removed.error)
  assert.equal(existsSync(dir), false, '目录应该被彻底删掉')
  assert.equal(existsSync(path.join(dshHome, 'storages', 'session_projcache', 'sessions', 'session-abc.json')), false, '投影缓存也清掉')
  const after = JSON.parse(readFileSync(file, 'utf8'))
  assert.deepEqual(after.global.archivedSessionIds, ['missing-999'], '只删这一条，历史悬空 id 不动')
  assert.deepEqual(after.global.pinnedSessionIds, [])
  assert.deepEqual(after.tables.workspaces.ws.sessionIds, ['keep'])
  assert.deepEqual(after.tables.workspaces.other.sessionIds, [])
  const listed = listOf(dshHome)
  assert.equal(listed.total, 0, '列表里不该再有它')
})

test('占用中的会话拒绝归档与删除：读 TUI 挂载账本', async () => {
  const dshHome = path.join(tmp(), '.dsh')
  const tuiData = path.join(tmp(), 'tui-data')
  mkdirSync(tuiData, { recursive: true })
  makeSession({ dshHome })
  writeFileSync(path.join(tuiData, 'session-mounts.json'), JSON.stringify({
    version: 1,
    owners: [{ pid: process.pid, startedAt: Date.now(), sessionIds: ['session-abc'] }],
  }))
  const scope = ctx(dshHome, { DSH_TUI_DATA_DIR: tuiData })
  const listed = sessions.list({ dshHome, env: scope.env })
  assert.equal(listed.sessions[0].locked, true)
  assert.equal(listed.sessions[0].mounted, true)
  const archived = await sessions.archive(scope, { id: 'session-abc' })
  assert.equal(archived.ok, false)
  assert.equal(archived.code, 'session-locked')
  const removed = await sessions.remove(scope, { id: 'session-abc' })
  assert.equal(removed.ok, false)
  assert.equal(removed.code, 'session-locked')
})

test('导出成 Markdown 带元信息', () => {
  const dshHome = path.join(tmp(), '.dsh')
  makeSession({ dshHome })
  const md = sessions.exportMarkdown({ dshHome }, { id: 'session-abc' })
  assert.equal(md.ok, true)
  assert.match(md.markdown, /# 测试会话/)
  assert.match(md.markdown, /帮我看看这个/)
  assert.match(md.markdown, /好的，我看下/)
})

test('路径段编解码可逆（cwd 目录名）', () => {
  for (const raw of ['/home/agent', '/mnt/d/Projects/Nodejs/dsh-unarmor', 'C:\\Users\\x', 'a.b-c_d']) {
    assert.equal(sessions.decodeSegment(sessions.encodeSegment(raw)), raw)
  }
})

test('移除工作区：官方语义只删登记，不要求空、不动目录与会话日志', async () => {
  const dshHome = path.join(tmp(), '.dsh')
  const dir = makeSession({ dshHome })
  const file = writeWorkspace(dshHome, {
    workspaces: {
      'ws-empty': { path: '/tmp/empty', title: '空工作区', sessionIds: [] },
      'ws-full': { path: '/tmp/work', title: '有会话', sessionIds: ['session-abc'] },
    },
  })

  const removed = await sessions.removeWorkspace(ctx(dshHome), { id: 'ws-full' })
  assert.equal(removed.ok, true, removed.error)
  assert.equal(existsSync(dir), true, '会话目录保留')
  const doc = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal('ws-full' in doc.tables.workspaces, false, '记录删掉了')
  assert.deepEqual(doc.global.workspaceIds, ['ws-empty'], '索引一起清')
  const listed = listOf(dshHome)
  assert.equal(listed.workspaces.length, 1)
  assert.equal(listed.sessions[0].unregistered, true, '会话归未登记分组')
  assert.equal(await sessions.removeWorkspace(ctx(dshHome), { id: 'nope' }).then(r => r.ok), false)
})

test('批量：归档 / 还原 / 删除 都能真的作用到每个会话', async () => {
  const dshHome = path.join(tmp(), '.dsh')
  const a = makeSession({ dshHome, id: 'session-a', cwd: '/tmp/a' })
  const b = makeSession({ dshHome, id: 'session-b', cwd: '/tmp/b' })
  const scope = ctx(dshHome)

  const archived = await sessions.batch(scope, { action: 'archive', ids: ['session-a', 'session-b'] })
  assert.equal(archived.ok, true, JSON.stringify(archived.failed))
  assert.deepEqual(archived.done.sort(), ['session-a', 'session-b'])
  assert.equal(listOf(dshHome).archived, 2)
  assert.equal(existsSync(a) && existsSync(b), true, '归档不动文件')

  const restored = await sessions.batch(scope, { action: 'restore', ids: ['session-a', 'session-b'] })
  assert.equal(restored.done.length, 2)
  assert.equal(existsSync(a) && existsSync(b), true)

  const removed = await sessions.batch(scope, { action: 'remove', ids: ['session-a', 'session-b'] })
  assert.equal(removed.ok, true)
  assert.deepEqual(removed.done.sort(), ['session-a', 'session-b'])
  assert.equal(existsSync(a) || existsSync(b), false, '批量删除要真的删掉')
})

test('批量：空 ids / 未知 action 要明确报错，不能假装成功', async () => {
  const scope = ctx(path.join(tmp(), '.dsh'))
  const empty = await sessions.batch(scope, { action: 'remove', ids: [] })
  assert.equal(empty.ok, false)
  assert.match(empty.error, /没有选中/)
  const unknown = await sessions.batch(scope, { action: 'nope', ids: ['x'] })
  assert.match(unknown.error, /不支持/)
})

test('归档清单里的悬空 id 单独报出来，删完不留悬空', async () => {
  const home = path.join(tmp(), '.dsh')
  makeSession({ dshHome: home, id: 'ddd-444' })
  writeWorkspace(home, {
    workspaces: { ws: { path: '/tmp/work', title: '工作区', sessionIds: ['ddd-444'] } },
    archived: ['ddd-444', 'gone-999'],
  })
  assert.deepEqual(listOf(home).dangling, ['gone-999'], '清单里有、磁盘上没有的要单独报出来')

  const removed = await sessions.remove(ctx(home), { id: 'ddd-444' })
  assert.equal(removed.ok, true, removed.error)
  assert.equal(listOf(home).dangling.includes('ddd-444'), false, '删完别留悬空 id')
})

test('批量删除默认跳过归档行，要删归档必须显式声明', async () => {
  const home = path.join(tmp(), '.dsh')
  const c = ctx(home)
  makeSession({ dshHome: home, id: 'ddd-444' })
  makeSession({ dshHome: home, id: 'eee-555' })
  writeWorkspace(home, { archived: ['eee-555'] })

  const skipped = await sessions.batch(c, { action: 'remove', ids: ['ddd-444', 'eee-555'] })
  assert.equal(skipped.ok, true)
  assert.deepEqual(skipped.skipped, ['eee-555'])
  assert.equal(existsSync(path.join(home, 'sessions', sessions.encodeSegment('/tmp/work'), 'eee-555')), true)

  const removed = await sessions.batch(c, { action: 'remove', ids: ['eee-555'], includeArchived: true })
  assert.equal(removed.ok, true)

  makeSession({ dshHome: home, id: 'fff-666' })
  writeWorkspace(home, { archived: ['fff-666'] })
  const onlyArchived = await sessions.batch(c, { action: 'remove', ids: ['fff-666'] })
  assert.equal(onlyArchived.ok, false)
  assert.match(onlyArchived.error, /includeArchived|单条/)
})
