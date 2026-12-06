#!/usr/bin/env node
// 刷新 market/index.json 的 versions：按 npm 上的发布时间重建，其余展示字段保持原样。
//
//   node market/build.mjs          重写 index.json
//   node market/build.mjs --check  只比较，不落盘；不一致时退出码 1
//
// 之所以要脚本：publishTimestamp 必须是精确的 Unix 秒，手工换算迟早写错；engines.dsh 也要跟着包里的一致。
// 每次发完插件跑一次即可。展示字段（标题、描述、图标、分类、关键词）仍在 index.json 里手改。
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const file = join(root, 'market', 'index.json')
const check = process.argv.includes('--check')

// npm 的阶段占位版本（`0.0.0-stage` 之类）不是可安装的发布，不进索引。
const placeholder = version => /^0\.0\.0-/u.test(version)

async function registryVersions(name) {
  // 必须请求完整文档：缩写格式（application/vnd.npm.install-v1+json）里没有 time。
  const response = await fetch(`https://registry.npmjs.org/${name.replace('/', '%2F')}`, {
    headers: { accept: 'application/json' },
  })
  if (!response.ok) throw new Error(`${name}: registry returned ${response.status}`)
  const document = await response.json()
  const times = document.time ?? {}
  const versions = Object.keys(times)
    .filter(version => version !== 'created' && version !== 'modified' && !placeholder(version))
    .map(version => ({
      version,
      publishTimestamp: Math.floor(Date.parse(times[version]) / 1000),
      source: { type: 'npm' },
      ...document.versions?.[version]?.engines?.dsh === undefined
        ? {}
        : { engines: { dsh: document.versions[version].engines.dsh } },
    }))
    .sort((left, right) => right.publishTimestamp - left.publishTimestamp)
  // 一条都没有说明文档没按完整格式返回；宁可报错，也不要写出一个空 versions。
  if (versions.length === 0) throw new Error(`${name}: registry returned no published versions`)
  return versions
}

const index = JSON.parse(readFileSync(file, 'utf8'))
for (const plugin of index.plugins) {
  if (plugin.versions.some(version => version.source?.type !== 'npm')) continue
  plugin.versions = await registryVersions(plugin.name)
}

const text = `${JSON.stringify(index, null, 2)}\n`
if (check) {
  if (readFileSync(file, 'utf8') === text) {
    console.log('market/index.json 已是最新')
  } else {
    console.error('market/index.json 与 npm 上的版本不一致，运行 node market/build.mjs 刷新')
    process.exitCode = 1
  }
} else {
  writeFileSync(file, text)
  for (const plugin of index.plugins) {
    console.log(`${plugin.name}: ${plugin.versions.map(version => version.version).join(', ')}`)
  }
}
