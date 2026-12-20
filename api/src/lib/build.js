/*
 * lib/build.js —— 大作业「提交 → 预览」的构建队列表
 *
 * 主进程只干三件事：
 *   ① 排队（一次只跑一个构建，串行 —— 免得多份同时吃 CPU）
 *   ② 起**子进程**（真正干活的是 build-worker.js；带 Node 权限模型）
 *   ③ 管超时（60 秒还没完就 kill）
 *
 * 为什么串行：vite build 是单核吃满的活，并行只会互相拖。
 * 一个班 50 人同时交，排在后面的等一会儿没关系（反正是后台跑）。
 *
 * 为什么是 fork 子进程 + --permission 而不是 worker_threads（审计 C-01）：
 *   worker_threads 与主进程同权限；一旦学生代码能从某条路被执行，
 *   就能读 data/config.json（教师口令 / HMAC 密钥）和 teach.db。
 *   子进程开权限模型后，读 / 写只允许白名单里的路径 —— 别的全 ERR_ACCESS_DENIED。
 */
import { fork } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import * as store from './buildstore.js'
import * as submitStore from './submitstore.js'

/** 一次构建最多给多久（毫秒）。超了就杀 */
const BUILD_TIMEOUT = 60 * 1000

/** 待构建队列（存的是 submission 记录） */
const queue = []
/** 已经在队列 / 正在跑的提交 id（去重：连点「重新构建」不会排两次） */
const known = new Set()
let busy = false

/**
 * web 目录（vite / vue 在里面）。
 *
 * 用 fileURLToPath 而不是 new URL().pathname：
 * 项目路径里有中文（课堂系统），pathname 是 **URL 编码**过的
 * （%E8%AF%BE%E5%A0%82...），拿它拼路径 vite 就找不到。
 */
function webDir() {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../web')
}

/** 这次提交里的 zip 绝对路径 */
function zipsOf(sub) {
  const dir = submitStore.dirOf('project', sub.classId, sub.sid, sub.assignmentId)
  return (sub.files || [])
    .filter((f) => /\.zip$/i.test(String(f)))
    .map((f) => path.join(dir, f))
    .filter((p) => fs.existsSync(p))
}

/**
 * 请求构建（排队）。
 *
 * @param {object} sub  submission 记录（要有 id / classId / sid / assignmentId / files）
 * @returns {{queued: boolean, reason?: string}}
 */
export function requestBuild(sub) {
  if (!sub || !sub.id) return { queued: false, reason: '没有提交记录' }
  if (known.has(sub.id)) return { queued: true, reason: '已经在队列里了' }

  const zips = zipsOf(sub)
  if (!zips.length) {
    store.writeStatus(sub.id, {
      state: 'failed',
      error: '这次提交里没有 zip 包 —— 只有 zip 才能拿来预览（要交一个打包好的项目）',
    })
    return { queued: false, reason: '没有 zip' }
  }

  known.add(sub.id)
  queue.push(sub)
  store.writeStatus(sub.id, { state: 'queued' })
  pump()
  return { queued: true }
}

/** 强制重来：清掉上次的产物再排一次 */
export function rebuild(sub) {
  if (!sub || !sub.id) return { queued: false, reason: '没有提交记录' }
  /* 正在跑的同 id 任务不重复排（known 里有就等它跑完） */
  if (known.has(sub.id)) return { queued: true, reason: '正在构建中' }
  store.clear(sub.id)
  return requestBuild(sub)
}

/** 队列泵：一次一个 */
function pump() {
  if (busy) return
  const job = queue.shift()
  if (!job) return
  busy = true
  runBuild(job)
    .catch((e) => {
      store.writeStatus(job.id, { state: 'failed', error: '构建进程挂了：' + String((e && e.message) || e).slice(0, 200) })
    })
    .finally(() => {
      busy = false
      known.delete(job.id)
      pump()
    })
}

/**
 * Windows 上权限路径比对区分盘符大小写（`E:/` 和 `e:/` 是两条不同的规则）。
 * 两种写法都放进去；其它平台原样。
 */
function pathVariants(p) {
  const s = String(p)
  if (process.platform !== 'win32') return [s]
  const out = [s]
  if (/^[A-Za-z]:/.test(s)) {
    const lower = s.replace(/^([A-Z]):/, (m, d) => d.toLowerCase() + ':')
    const upper = s.replace(/^([a-z]):/, (m, d) => d.toUpperCase() + ':')
    if (out.indexOf(lower) < 0) out.push(lower)
    if (out.indexOf(upper) < 0) out.push(upper)
  }
  return out
}

/**
 * 子进程的权限标志（Node 权限模型）。白名单尽量窄：
 *
 *   读   api/src/lib（worker 自己 + zipfile.js）、根 node_modules（yauzl）、
 *        web（vite / plugin-vue / vue 共享运行时）、srcDir、distDir
 *   写   srcDir（解压）、distDir（build 产物）
 *   允许 child_process（esbuild 是外部二进制）、allow-addons（rollup 原生模块）
 *   不给 --allow-worker / --allow-wasi
 *
 * 结果：读不到 data/config.json（教师口令 / HMAC 密钥）、读不到 teach.db、写不了别处。
 * 即使学生代码从某个入口被执行，也拿不到敏感文件。
 */
function permissionFlags(srcDir, distDir, zips) {
  let has = () => false
  try {
    has = (f) => process.allowedNodeEnvironmentFlags.has(f)
  } catch (e) {
    return []
  }
  let flag = ''
  if (has('--permission')) flag = '--permission'
  else if (has('--experimental-permission')) flag = '--experimental-permission'
  /* Node 太老没有权限模型：退化成普通子进程（仍有独立进程 + 环境清理） */
  if (!flag) return []

  const libDir = path.dirname(fileURLToPath(import.meta.url))
  const rootDir = path.resolve(libDir, '../../..') // 课堂系统/
  /*
   * data/builds/<提交id>/ —— src / dist 的父级。
   * 建目录、删旧目录都要写这个父级；不放行它，rm/mkdir 会 ERR_ACCESS_DENIED。
   */
  const buildDir = path.dirname(srcDir)
  const readPaths = [
    libDir,
    path.join(rootDir, 'node_modules'), // yauzl（api 依赖在根）
    path.join(rootDir, 'web'), // web/node_modules：vite + vue + plugin-vue
    buildDir,
    /* 要解压的 zip 在学生的提交目录里（data/students/…），只放行这几个文件 */
    ...(zips || []),
  ]
  const writePaths = [buildDir]

  const flags = [flag]
  for (const p of readPaths) for (const v of pathVariants(p)) flags.push('--allow-fs-read=' + v)
  for (const p of writePaths) for (const v of pathVariants(p)) flags.push('--allow-fs-write=' + v)
  flags.push('--allow-child-process') // vite 用 esbuild（外部二进制）
  if (has('--allow-addons')) flags.push('--allow-addons') // rollup 的原生模块
  return flags
}

/** 真正起子进程跑一次构建 */
function runBuild(sub) {
  const t0 = Date.now()
  store.writeStatus(sub.id, { state: 'building', startedAt: new Date(t0).toISOString(), ms: 0 })

  const srcDir = store.srcDirOf(sub.id)
  const distDir = store.distDirOf(sub.id)
  const job = { subId: sub.id, zips: zipsOf(sub), srcDir, distDir, webDir: webDir() }

  return new Promise((resolve) => {
    const env = Object.assign({}, process.env, {
      TS_BUILD_JOB: Buffer.from(JSON.stringify(job), 'utf8').toString('base64'),
    })
    /* 别把宿主环境的 NODE_OPTIONS 传进去（--require 之类能绕过权限模型） */
    delete env.NODE_OPTIONS

    const workerPath = fileURLToPath(new URL('./build-worker.js', import.meta.url))
    const child = fork(workerPath, [], {
      execArgv: permissionFlags(srcDir, distDir, job.zips),
      env,
      /* stderr 收着，异常退出时拿来报错（里面可能有 vite 的报错栈） */
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      windowsHide: true,
    })

    let stderrTail = ''
    try {
      child.stderr.on('data', (c) => {
        stderrTail = (stderrTail + String(c)).slice(-1500)
      })
    } catch (e) {
      /* stderr 拿不到不影响 */
    }

    let done = false
    const timer = setTimeout(() => {
      if (done) return
      done = true
      try {
        child.kill('SIGKILL')
      } catch (e) {
        /* */
      }
      store.writeStatus(sub.id, {
        state: 'failed',
        error: '构建超时（超过 ' + BUILD_TIMEOUT / 1000 + ' 秒）—— 项目可能太大了，或者有死循环',
        ms: Date.now() - t0,
      })
      resolve()
    }, BUILD_TIMEOUT)

    child.on('message', (msg) => {
      if (!msg) return
      if (msg.type === 'progress') {
        /* 进度只更新 stage，不动别的（不然会把 startedAt 冲掉） */
        const cur = store.readStatus(sub.id) || {}
        store.writeStatus(sub.id, Object.assign({}, cur, { state: 'building', stage: msg.stage }))
        return
      }
      if (msg.type === 'done') {
        if (done) return
        done = true
        clearTimeout(timer)
        if (msg.ok) {
          /*
           * previewKey：预览 URL 里那个随机串（见 routes/projectpreview.js 顶部注释）。
           * 每次重建都换新的 —— 旧链接（比如当初发给别人的）就失效了。
           */
          store.writeStatus(sub.id, {
            state: 'ok',
            engine: msg.engine || 'vite',
            files: msg.files || 0,
            ms: msg.ms || Date.now() - t0,
            error: '',
            previewKey: randomBytes(24).toString('hex'),
          })
        } else {
          store.writeStatus(sub.id, { state: 'failed', error: msg.error || '构建失败', ms: Date.now() - t0 })
        }
        resolve()
      }
    })
    child.on('error', (e) => {
      if (done) return
      done = true
      clearTimeout(timer)
      store.writeStatus(sub.id, { state: 'failed', error: String((e && e.message) || e).slice(0, 300) })
      resolve()
    })
    child.on('exit', (code, signal) => {
      if (done) return
      done = true
      clearTimeout(timer)
      if (code !== 0) {
        /* 去掉权限模型的 SecurityWarning 噪声，留真正的报错 */
        const tail = String(stderrTail || '')
          .split(/\r?\n/)
          .filter((l) => l.trim() && l.indexOf('SecurityWarning') < 0 && l.indexOf('trace-warnings') < 0)
          .slice(-3)
          .join(' ')
          .slice(0, 300)
        store.writeStatus(sub.id, {
          state: 'failed',
          error: '构建进程异常退出（code ' + code + (signal ? ' / ' + signal : '') + '）' + (tail ? '：' + tail : ''),
        })
      }
      resolve()
    })
  })
}

/** 查询某份提交的构建状态 */
export function statusOf(subId) {
  return store.readStatus(subId)
}

export { store as buildStore }
