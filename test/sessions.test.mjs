import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { mkdirSync, writeFileSync, existsSync } from 'node:fs'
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

  assert.equal(sessions.archive(ctx(dshHome), { id: 'session-abc' }).ok, true)
  assert.equal(existsSync(dir), false, '原目录应该被挪走')
  assert.equal(sessions.list({ dshHome }).sessions[0].archived, true)
  assert.equal(sessions.list({ dshHome }).active, 0)

  assert.equal(sessions.restore(ctx(dshHome), { id: 'session-abc' }).ok, true)
  assert.equal(existsSync(dir), true, '应该挪回原处')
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

test('空工作区能显示、能删；有真实会话时拒绝', () => {
  const dshHome = path.join(tmp(), '.dsh')
  makeSession({ dshHome })
  // 造一个工作区记账：一个空、一个有会话
  const file = sessions.workspaceFile({ dshHome })
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify({
    unit: { name: 'workspaces', version: 1 },
    global: {},
    tables: { workspaces: {
      'ws-empty': { path: '/tmp/empty', title: '空工作区', sessionIds: ['已经不存在的id'] },
      'ws-full': { path: '/tmp/work', title: '有会话', sessionIds: ['session-abc'] },
    } },
  }))
  const list0 = sessions.list({ dshHome })
  assert.equal(list0.workspaces.length, 2, '空工作区也要列出来')
  assert.equal(list0.workspaces.find(item => item.id === 'ws-empty').empty, true)

  assert.equal(sessions.removeWorkspace(ctx(dshHome), { id: 'ws-full' }).ok, false, '有会话不许删')
  const removed = sessions.removeWorkspace(ctx(dshHome), { id: 'ws-empty' })
  assert.equal(removed.ok, true, '只留过期 id 的空工作区可以删')
  assert.equal(sessions.list({ dshHome }).workspaces.length, 1)
})
