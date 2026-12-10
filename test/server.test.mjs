import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { fakeGlobalDsh, fakeProfile, tmp } from './helpers.mjs'
import { makeContext } from '../packages/core/src/context.mjs'
import { createDshcServer } from '../packages/daemon/src/server.mjs'

async function withServer(run) {
  const home = tmp()
  const dshHome = path.join(home, '.dsh')
  fakeGlobalDsh(home)
  fakeProfile(dshHome, 'dsh-tui', { bundles: ['@deepseek-ai/dsh-tui'], mcp: 2 })
  const ctx = makeContext({ env: {}, home, dshHome, profile: 'dsh-tui' })
  const quiet = { log: () => {}, warn: () => {} }
  const handle = createDshcServer({ ctx, host: '127.0.0.1', port: 0, logger: quiet })
  await new Promise(resolve => handle.server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${handle.server.address().port}`
  try { await run(base) } finally { await handle.close() }
}

test('面板页与 healthz（含 dshHome）', async () => {
  await withServer(async base => {
    const page = await fetch(`${base}/`)
    assert.equal(page.status, 200)
    const html = await page.text()
    assert.match(html, /dshc 面板/)
    const health = await (await fetch(`${base}/healthz`)).json()
    assert.ok(health.dshHome, 'healthz 必须暴露 dshHome，避免连错目录')
  })
})

test('/healthz 存活', async () => {
  await withServer(async base => {
    const response = await fetch(`${base}/healthz`)
    assert.equal(response.status, 200)
    assert.equal((await response.json()).ok, true)
  })
})

test('/api/schema 下发 op 表', async () => {
  await withServer(async base => {
    const body = await (await fetch(`${base}/api/schema`)).json()
    assert.equal(body.version, 1)
    assert.ok(body.ops.some(op => op.name === 'legacy.status'))
  })
})

test('/api/state 返回完整快照', async () => {
  await withServer(async base => {
    const state = await (await fetch(`${base}/api/state`)).json()
    assert.equal(state.hosts.length, 1)
    assert.equal(state.profiles.length, 1)
    assert.ok(state.capabilities['unarmor.enable'])
    assert.ok(state.fingerprint)
  })
})

test('两次请求共用缓存（指纹一致）', async () => {
  await withServer(async base => {
    const first = await (await fetch(`${base}/api/state`)).json()
    const second = await (await fetch(`${base}/api/state`)).json()
    assert.equal(first.fingerprint, second.fingerprint)
    assert.equal(first.generatedAt, second.generatedAt)
  })
})

test('/api/commands 执行 state.get；未知 op 与坏参数返回 400', async () => {
  await withServer(async base => {
    const post = payload => fetch(`${base}/api/commands`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
    })

    const ok = await (await post({ id: 'c1', op: 'state.get', args: {} })).json()
    assert.equal(ok.ok, true)
    assert.equal(ok.result.hosts.length, 1)

    assert.equal((await post({ op: 'nope.op' })).status, 400)
    assert.equal((await post({ op: 'state.get', args: { x: 1 } })).status, 400)
  })
})

test('404 兜底', async () => {
  await withServer(async base => {
    assert.equal((await fetch(`${base}/api/unknown`)).status, 404)
  })
})
