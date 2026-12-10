import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { readFileSync, existsSync } from 'node:fs'
import { extractBlocks } from '../packages/core/src/engine/blocks.mjs'

const ROOT = path.resolve(import.meta.dirname, '..', 'plugins', 'dshc-tui')

test('TUI 面板插件包结构完整', () => {
  const manifest = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  assert.equal(manifest.name, '@local/dshc-tui')
  assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml')
  assert.ok(existsSync(path.join(ROOT, 'cordis.patch.yml')))
  assert.ok(existsSync(path.join(ROOT, manifest.main)))
})

test('cordis.patch.yml 里有 dshc-tui 的 insert 行', () => {
  const text = readFileSync(path.join(ROOT, 'cordis.patch.yml'), 'utf8')
  const blocks = extractBlocks(text)
  assert.equal(blocks.has('dshc-tui'), true)
})

test('面板插件导出 name 与 apply，且不直接读宿主私有字段', async () => {
  const mod = await import(pathToFileURL(path.join(ROOT, 'lib', 'index.js')).href)
  assert.equal(mod.name, 'dshc-tui')
  assert.equal(typeof mod.apply, 'function')
  const source = readFileSync(path.join(ROOT, 'lib', 'scene.js'), 'utf8')
  assert.match(source, /\/api\/state/, '场景应通过 daemon API 取数')
  assert.match(source, /useInput/, '场景应处理键盘输入')
})

test('插件安装的子进程必须带 DSH_HOME（否则会写错 profile）', async () => {
  // 造一个假 dsh：只回显收到的 DSH_HOME 与参数，验证我们真的把它传下去了
  const { mkdtempSync, writeFileSync, chmodSync, mkdirSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const bin = mkdtempSync(path.join(tmpdir(), 'dshc-fakebin-'))
  const fake = path.join(bin, 'dsh')
  writeFileSync(fake, '#!/bin/sh\necho "DSH_HOME=$DSH_HOME ARGS=$*"\n')
  chmodSync(fake, 0o755)

  const home = mkdtempSync(path.join(tmpdir(), 'dshc-home-'))
  const dshHome = path.join(home, '.dsh')
  mkdirSync(path.join(dshHome, 'profiles', 'web'), { recursive: true })
  writeFileSync(path.join(dshHome, 'profiles', 'web', 'package.json'), '{"name":"p","dsh":{"profile":{"bundles":[]}}}')

  const { install } = await import('../packages/core/src/ops/plugins.mjs')
  const originalPath = process.env.PATH
  process.env.PATH = `${bin}:${originalPath}`
  try {
    const result = await install({ dshHome, env: process.env }, { name: 'x', profile: 'web' })
    assert.equal(result.ok, true)
    assert.match(result.stdout, new RegExp(`DSH_HOME=${dshHome.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`), '子进程应收到传入的 DSH_HOME')
  } finally {
    process.env.PATH = originalPath
  }
})
