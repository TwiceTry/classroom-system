/*
 * lib/buildstore.js —— 大作业「提交 → 预览」的构建产物落盘
 *
 * 目录（按**提交 id** 分，不是按作业 id）：
 *   data/builds/<提交id>/
 *     src/          解压出来的学生源码
 *     dist/         构建产物（预览读的就是它）
 *     build.json    { state, startedAt, ms, engine, error, files }
 *
 * 为什么不写回学生提交目录：
 *   提交目录里那份是**学生的原件**，一个字节都不能动。
 *   重建一次就覆盖 dist，不会累积垃圾。
 */
import fs from 'node:fs'
import path from 'node:path'
import { config } from '../config.js'

/** 提交 id 当目录名用：只留安全字符，防越界 */
function safeSeg(id) {
  return String(id || '').replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 80) || 'x'
}

export function rootDir() {
  return path.join(config.dataDir, 'builds')
}

export function dirOf(subId) {
  return path.join(rootDir(), safeSeg(subId))
}

export function srcDirOf(subId) {
  return path.join(dirOf(subId), 'src')
}

export function distDirOf(subId) {
  return path.join(dirOf(subId), 'dist')
}

export function statusFileOf(subId) {
  return path.join(dirOf(subId), 'build.json')
}

/** 读构建状态；没构建过返回 null */
export function readStatus(subId) {
  const f = statusFileOf(subId)
  if (!fs.existsSync(f)) return null
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'))
  } catch (e) {
    return null
  }
}

/** 写构建状态（覆盖） */
export function writeStatus(subId, obj) {
  const dir = dirOf(subId)
  fs.mkdirSync(dir, { recursive: true })
  const data = Object.assign({ subId, updatedAt: new Date().toISOString() }, obj)
  fs.writeFileSync(statusFileOf(subId), JSON.stringify(data, null, 2), 'utf8')
  return data
}

/** 整份清掉（重建前 / 提交被覆盖时） */
export function clear(subId) {
  try {
    fs.rmSync(dirOf(subId), { recursive: true, force: true })
  } catch (e) {
    /* 忽略 */
  }
}

/** dist 里找得到某个文件吗（预览路由用） */
export function distFile(subId, rel) {
  const base = path.resolve(distDirOf(subId))
  const full = path.resolve(base, String(rel || '').replace(/^\/+/, ''))
  if (full !== base && !full.startsWith(base + path.sep)) return null
  if (!fs.existsSync(full) || !fs.statSync(full).isFile()) return null
  return full
}

export function distExists(subId) {
  const d = distDirOf(subId)
  if (!fs.existsSync(d)) return false
  return fs.existsSync(path.join(d, 'index.html'))
}
