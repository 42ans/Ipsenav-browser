/**
 * DSH 插件壳的两条硬约束：
 * - 五个设置字段必须是 volatile，否则 settings.describe 投影不出 form；
 * - volatile 保存只重建运行时、不重挂插件：工具注销/重注册，且多次保存串行。
 *
 * 不启动浏览器、不连 CLI：createRuntime 在第一次 RPC 前不会 spawn 子进程。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// 插件有自己的 schemastery 依赖；干净 checkout 里没装插件依赖时跳过，
// 不让核心的零依赖测试套件因为插件而失败。
let plugin
let skip
try {
  plugin = await import('../plugins/dsh-plugin-ipsenav-browser/index.js')
} catch (error) {
  if (error?.code !== 'ERR_MODULE_NOT_FOUND') throw error
  skip = `插件依赖未安装：${error.message}`
}
const { Config, apply } = plugin ?? {}

const FIELDS = ['repo', 'profile', 'mediaDir', 'actTimeoutSeconds', 'openOnStart']

test('包拆分：核心与 DSH 插件是两个包，插件显示名中英分开', () => {
  const core = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const pluginDir = new URL('../plugins/dsh-plugin-ipsenav-browser/', import.meta.url)
  const manifest = JSON.parse(readFileSync(new URL('package.json', pluginDir), 'utf8'))
  const zh = JSON.parse(readFileSync(new URL('locale/zh.json', pluginDir), 'utf8'))
  const en = JSON.parse(readFileSync(new URL('locale/en.json', pluginDir), 'utf8'))

  assert.equal(core.name, 'ipsenav-browser-core')
  assert.equal(manifest.name, 'dsh-plugin-ipsenav-browser')
  assert.equal(manifest.exports['./locale/*.json'], './locale/*.json')
  assert.ok(manifest.files.includes('locale/*.json'))
  assert.ok(manifest.files.includes('act-result.js'), 'act 结果分类模块必须随插件发布')
  assert.equal(zh.meta.title, 'Ipsenav 浏览器')
  assert.equal(en.meta.title, 'Ipsenav Browser')
})

test('可发布：插件不设 private、声明 engines.dsh，并锁定同版本的 core 依赖', () => {
  const core = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const pluginDir = new URL('../plugins/dsh-plugin-ipsenav-browser/', import.meta.url)
  const manifest = JSON.parse(readFileSync(new URL('package.json', pluginDir), 'utf8'))

  assert.equal(manifest.private, undefined, 'private 会让 npm publish 与 DSH 索引都跳过它')
  assert.ok(manifest.engines?.dsh, '没有 engines.dsh 时 DSH 只能退回检查 @deepseek-ai/dsh* peer')
  assert.equal(manifest.engines.dsh, '^0.3.0-rc.3', '接受 DSH 0.3.0-rc.3 与 0.3.x，不接受 0.4')
  assert.ok(manifest.engines?.node)
  // core 必须已发布，否则装插件时解析不到依赖：依赖范围跟着核心版本走。
  assert.equal(manifest.dependencies?.['ipsenav-browser-core'], `^${core.version}`)
  assert.equal(manifest.dsh?.bundle?.patch, './cordis.patch.yml')
})

test('Config：设置字段全部是 volatile，默认值可解析', { skip }, () => {
  for (const field of FIELDS) {
    assert.equal(Config.dict[field].meta.volatile, true, `${field} 必须是 volatile`)
  }
  const value = Config({})
  assert.equal(value.repo.get(), '')
  assert.equal(value.profile.get(), 'work')
  assert.equal(value.mediaDir.get(), '')
  assert.equal(value.actTimeoutSeconds.get(), 180)
  assert.equal(value.openOnStart.get(), false)
})

test('apply：volatile 保存重建运行时，工具不重复且卸载后清空', { skip }, async () => {
  const values = { repo: '', profile: 'work', mediaDir: '', actTimeoutSeconds: 180, openOnStart: false }
  const config = Object.fromEntries(FIELDS.map((key) => [key, { get: () => values[key] }]))

  const events = new Map()
  const active = new Set()
  let removed = 0
  let skills = 0
  let cleanup = null

  const ctx = {
    inject(names, callback) {
      if (names.includes('skills')) callback({ skills: { register: () => { skills += 1 } } })
    },
    effect(callback) {
      cleanup = callback()
    },
    on(name, listener) {
      events.set(name, [...(events.get(name) ?? []), listener])
      return () => events.set(name, (events.get(name) ?? []).filter((item) => item !== listener))
    },
    tools: {
      register(definition) {
        active.add(definition.name)
        return () => {
          active.delete(definition.name)
          removed += 1
        }
      },
    },
  }
  const emit = (name) => {
    for (const listener of events.get(name) ?? []) listener()
  }
  const waitFor = async (predicate) => {
    for (let i = 0; i < 100; i += 1) {
      if (predicate()) return
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    throw new Error('等待 volatile 重建超时')
  }

  apply(ctx, config)
  assert.equal(active.size, 13)
  assert.equal(skills, 1)
  assert.equal((events.get('loader/volatile-update') ?? []).length, 1)

  values.profile = 'alt'
  emit('loader/volatile-update')
  await waitFor(() => removed === 13 && active.size === 13)

  // 连续两次保存必须排队，不能重叠成 26 个活动工具。
  values.actTimeoutSeconds = 240
  emit('loader/volatile-update')
  values.mediaDir = 'D:\\media'
  emit('loader/volatile-update')
  await waitFor(() => removed === 39 && active.size === 13)
  assert.equal((events.get('loader/volatile-update') ?? []).length, 1)

  cleanup()
  await waitFor(() => active.size === 0)
  assert.equal(removed, 52)
})
