import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { zstdCompressSync } from 'node:zlib'
import { tmp } from './helpers.mjs'
import * as sessions from '../packages/core/src/ops/sessions.mjs'

/** 测试里没有 dsh 在跑，但本机可能有——统一用 env 跳过闸门。 */
const ctx = dshHome => ({ dshHome, env: { DSHC_SKIP_HOST_GUARD: '1' } })

/** 造一条真会话：zstd 压缩的 JSONL + 投影缓存。 */
function makeSession({ dshHome, cwd = '/tmp/work', id = 'session-abc', title = '测试会话', turns = 2 }) {
  const slug = sessions.encodeSegment(cwd)
  const dir = path.join(dshHome, 'sessions', slug, id)
  mkdirSync(dir, { recursive: true })
  const events = [
    { type: 'session', version: 4, id, createdAt: 1796900000000, cwd },
    { type: 'user/message', time: 1796900000001, data: { content: [{ type: 'text', text: '帮我看看这个' }], source: { kind: 'user' } } },
    { type: 'user/message', time: 1796900000002, data: { content: [{ type: 'text', text: '<system-reminder>噪声</system-reminder>' }], source: { kind: 'system' } } },
    { type: 'assistant/attempt', time: 1796900000003, data: { stream: [{ type: 'chunk', chunk: { text: '好的，我看下' } }] } },
    { type: 'session/title', data: { title } },
  ]
  writeFileSync(path.join(dir, 'session.v4.jsonl.zstd'), zstdCompressSync(Buffer.from(events.map(item => JSON.stringify(item)).join('\n'))))
  const cacheDir = path.join(dshHome, 'storages', 'session_projcache', 'sessions')
  mkdirSync(cacheDir, { recursive: true })
  writeFileSync(path.join(cacheDir, `${id}.json`), JSON.stringify({
    version: 1,
    record: { rows: { title: { val: title }, turnBoundary: { val: { lastTurn: turns } }, sessionListMetadata: { val: { lastPromptAt: 1796900000003 } } } },
  }))
  return dir
}

test('会话列表：标题、目录、轮数都对；系统注入不算用户消息', () => {
  const dshHome = path.join(tmp(), '.dsh')
  makeSession({ dshHome })
  const result = sessions.list({ dshHome })
  assert.equal(result.total, 1)
  const row = result.sessions[0]
  assert.equal(row.id, 'session-abc')
  assert.equal(row.cwd, '/tmp/work')
  assert.equal(row.title, '测试会话')
  assert.equal(row.turns, 2)
  assert.equal(row.archived, false)

  const detail = sessions.read({ dshHome }, { id: 'session-abc' })
  assert.equal(detail.ok, true)
  assert.deepEqual(detail.messages.map(item => item.role), ['user', 'assistant'], '只留真人和助手')
})

test('改名只写自己的覆盖表，不动宿主缓存', () => {
  const dshHome = path.join(tmp(), '.dsh')
  makeSession({ dshHome })
  assert.equal(sessions.rename(ctx(dshHome), { id: 'session-abc', title: '新标题' }).ok, true)
  assert.equal(sessions.list({ dshHome }).sessions[0].title, '新标题')
  assert.equal(existsSync(sessions.metaFile({ dshHome })), true)
})

test('归档 → 还原 → 删除 的往返', () => {
  const dshHome = path.join(tmp(), '.dsh')
  const dir = makeSession({ dshHome })

  // 归档=只记 id（dsh 原生方式），不动文件——挪目录会被宿主当垃圾清掉
  assert.equal(sessions.archive(ctx(dshHome), { id: 'session-abc' }).ok, true)
  assert.equal(existsSync(dir), true, '文件不该被挪走')
  assert.equal(sessions.list({ dshHome }).sessions[0].archived, true)
  assert.equal(sessions.list({ dshHome }).active, 0)

  assert.equal(sessions.restore(ctx(dshHome), { id: 'session-abc' }).ok, true)
  assert.equal(existsSync(dir), true)
  assert.equal(sessions.list({ dshHome }).archived, 0)

  // 删除=彻底删除（不设回收站）
  const removed = sessions.remove(ctx(dshHome), { id: 'session-abc' })
  assert.equal(removed.ok, true)
  assert.equal(existsSync(dir), false, '目录应该被彻底删掉')
  assert.equal(existsSync(path.join(dshHome, 'storages', 'session_projcache', 'sessions', 'session-abc.json')), false, '标题缓存也清掉')
  const afterRemove = sessions.list({ dshHome })
  assert.equal(afterRemove.total, 0, '列表里不该再有它')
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

test('空工作区能显示、能删；删的时候索引和记录都要清', () => {
  const dshHome = path.join(tmp(), '.dsh')
  makeSession({ dshHome })
  const file = sessions.workspaceFile({ dshHome })
  mkdirSync(path.dirname(file), { recursive: true })
  const record = {
    unit: { name: 'workspace', version: 2 },
    global: { initialized: true, workspaceIds: ['ws-empty', 'ws-full'] },
    tables: { workspaces: {
      'ws-empty': { path: '/tmp/empty', title: '空工作区', sessionIds: [] },
      'ws-full': { path: '/tmp/work', title: '有会话', sessionIds: ['session-abc'] },
    } },
  }
  writeFileSync(file, JSON.stringify(record, null, 2))

  const listed = sessions.list({ dshHome })
  assert.equal(listed.workspaces.length, 2, '空工作区也要列出来')
  assert.equal(listed.workspaces.find(item => item.id === 'ws-empty').empty, true)

  // 有会话的工作区不许删
  assert.equal(sessions.removeWorkspace(ctx(dshHome), { id: 'ws-full' }).ok, false)

  // 空工作区可以删，且索引里那条也要消失（否则 dsh 起不来）
  const removed = sessions.removeWorkspace(ctx(dshHome), { id: 'ws-empty' })
  assert.equal(removed.ok, true, removed.error)
  const after = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal('ws-empty' in after.tables.workspaces, false, '记录删掉了')
  assert.deepEqual(after.global.workspaceIds, ['ws-full'], '索引里也不该再有它')
  assert.equal(sessions.list({ dshHome }).workspaces.length, 1)
})

test('批量：归档 / 激活 / 删除 都能真的作用到每个会话', () => {
  const dshHome = path.join(tmp(), '.dsh')
  const a = makeSession({ dshHome, id: 'session-a', cwd: '/tmp/a' })
  const b = makeSession({ dshHome, id: 'session-b', cwd: '/tmp/b' })
  const scope = ctx(dshHome)

  const archived = sessions.batch(scope, { action: 'archive', ids: ['session-a', 'session-b'] })
  assert.equal(archived.ok, true, JSON.stringify(archived.failed))
  assert.deepEqual(archived.done.sort(), ['session-a', 'session-b'])
  assert.equal(sessions.list({ dshHome }).archived, 2)
  assert.equal(existsSync(a) && existsSync(b), true, '归档不动文件')

  const restored = sessions.batch(scope, { action: 'restore', ids: ['session-a', 'session-b'] })
  assert.equal(restored.done.length, 2)
  assert.equal(existsSync(a) && existsSync(b), true)

  const removed = sessions.batch(scope, { action: 'remove', ids: ['session-a', 'session-b'] })
  assert.equal(removed.ok, true)
  assert.deepEqual(removed.done.sort(), ['session-a', 'session-b'])
  assert.equal(existsSync(a) || existsSync(b), false, '批量删除要真的删掉')
})

test('批量：空 ids / 未知 action 要明确报错，不能假装成功', () => {
  const scope = ctx(path.join(tmp(), '.dsh'))
  assert.equal(sessions.batch(scope, { action: 'remove', ids: [] }).ok, false)
  assert.match(sessions.batch(scope, { action: 'remove', ids: [] }).error, /没有选中/)
  assert.match(sessions.batch(scope, { action: 'nope', ids: ['x'] }).error, /不支持/)
})

/** 造一个"dsh web 端归档过"的 workspace.json：只有 archivedSessionIds，不动文件。 */
function writeWorkspace(dshHome, { archivedSessionIds = [], sessionIds = [] } = {}) {
  const file = path.join(dshHome, 'storages', 'workspace.json')
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify({
    unit: { name: 'workspace', version: 2 },
    global: { initialized: true, workspaceIds: ['ws-1'], archivedSessionIds, pinnedSessionIds: [] },
    tables: { workspaces: { 'ws-1': { path: '/tmp/work', title: 'x', sessionIds } } },
  }, null, 2), 'utf8')
  return file
}

/** 在老结构里造一条会话（id 自己给）。 */
function writeFakeSessionDir(dshHome, slug, id) {
  const dir = path.join(dshHome, 'sessions', slug, id)
  mkdirSync(dir, { recursive: true })
  const events = [
    { type: 'session', version: 4, id, createdAt: 1796900000000, cwd: '/tmp/work' },
    { type: 'user/message', time: 1796900000001, data: { content: [{ type: 'text', text: 'x' }], source: { kind: 'user' } } },
  ]
  writeFileSync(path.join(dir, 'session.v4.jsonl.zstd'), zstdCompressSync(Buffer.from(events.map(row => JSON.stringify(row)).join('\n') + '\n')))
  return dir
}

test('dsh web 端的归档（archivedSessionIds）要算进 archived，并回报悬空 id', () => {
  const home = tmp('dshc-sess-')
  writeFakeSessionDir(home, '--mnt-x--', 'aaa-111')
  writeFakeSessionDir(home, '--mnt-x--', 'bbb-222')
  writeWorkspace(home, { archivedSessionIds: ['aaa-111', 'gone-999'] })
  const result = sessions.list({ dshHome: home })
  const row = result.sessions.find(item => item.id === 'aaa-111')
  assert.equal(row.archived, true, '记在 archivedSessionIds 里的要标成归档')
  assert.equal(result.sessions.find(item => item.id === 'bbb-222').archived, false)
  assert.equal(result.archived, 1)
  assert.deepEqual(result.dangling, ['gone-999'], '清单里有、磁盘上没有的要单独报出来')
})

test('归档/还原用标记，不动文件（移动会被宿主清掉）', () => {
  const home = tmp('dshc-sess-')
  writeFakeSessionDir(home, '--mnt-x--', 'ccc-333')
  writeWorkspace(home, { archivedSessionIds: [] })
  const c = ctx(home)
  const before = sessions.list({ dshHome: home }).sessions.find(item => item.id === 'ccc-333')
  const archived = sessions.archive(c, { id: 'ccc-333', force: true })
  assert.equal(archived.ok, true)
  assert.equal(archived.mode, 'flag')
  assert.equal(existsSync(before.dir), true, '文件不该被挪走')
  assert.equal(sessions.list({ dshHome: home }).sessions.find(item => item.id === 'ccc-333').archived, true)

  const restored = sessions.restore(c, { id: 'ccc-333', force: true })
  assert.equal(restored.ok, true)
  assert.equal(sessions.list({ dshHome: home }).sessions.find(item => item.id === 'ccc-333').archived, false)
})

test('批量删除默认跳过归档行，要删归档必须显式声明', () => {
  const home = tmp('dshc-sess-')
  writeFakeSessionDir(home, '--mnt-x--', 'ddd-444')
  writeFakeSessionDir(home, '--mnt-x--', 'eee-555')
  writeWorkspace(home, { archivedSessionIds: ['ddd-444'] })
  const c = ctx(home)
  const skipped = sessions.batch(c, { action: 'remove', ids: ['ddd-444', 'eee-555'], force: true })
  assert.deepEqual(skipped.done, ['eee-555'])
  assert.deepEqual(skipped.skipped, ['ddd-444'])
  assert.equal(sessions.list({ dshHome: home }).sessions.some(item => item.id === 'ddd-444'), true, '归档的那条要留着')

  // 全选里带上了归档行、用户点头 → 显式 includeArchived 就能删
  const forced = sessions.batch(c, { action: 'remove', ids: ['ddd-444'], force: true, includeArchived: true })
  assert.deepEqual(forced.done, ['ddd-444'])
  assert.equal(sessions.list({ dshHome: home }).dangling.length, 0, '删完别留悬空 id')

  // 都不给 includeArchived 时报错要说人话
  writeFakeSessionDir(home, '--mnt-x--', 'fff-666')
  writeWorkspace(home, { archivedSessionIds: ['fff-666'] })
  const onlyArchived = sessions.batch(c, { action: 'remove', ids: ['fff-666'], force: true })
  assert.equal(onlyArchived.ok, false)
  assert.match(onlyArchived.error, /includeArchived|单条/)
})
