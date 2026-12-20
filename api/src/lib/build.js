/*
 * lib/build.js —— 大作业「提交 → 预览」的构建队列表
 *
 * 主进程只干三件事：
 *   ① 排队（一次只跑一个构建，串行 —— 免得多份同时吃 CPU）
 *   ② 起 worker 线程（真正干活的是 build-worker.js）
 *   ③ 管超时（60 秒还没完就 terminate）
 *
 * 为什么串行：vite build 是单核吃满的活，并行只会互相拖。
 * 一个班 50 人同时交，排在后面的等一会儿没关系（反正是后台跑）。
 */
import { Worker } from 'node:worker_threads'
import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { config } from '../config.js'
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

/** 真正起 worker 跑一次构建 */
function runBuild(sub) {
  const t0 = Date.now()
  store.writeStatus(sub.id, { state: 'building', startedAt: new Date(t0).toISOString(), ms: 0 })

  return new Promise((resolve) => {
    const worker = new Worker(new URL('./build-worker.js', import.meta.url), {
      workerData: {
        subId: sub.id,
        zips: zipsOf(sub),
        srcDir: store.srcDirOf(sub.id),
        distDir: store.distDirOf(sub.id),
        webDir: webDir(),
      },
      /* 给 worker 一点栈（vite 递归解析深） */
      resourceLimits: { maxOldGenerationSizeMb: 1024, maxYoungGenerationSizeMb: 128 },
    })

    let done = false
    const timer = setTimeout(() => {
      if (done) return
      done = true
      try {
        worker.terminate()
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

    worker.on('message', (msg) => {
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
    worker.on('error', (e) => {
      if (done) return
      done = true
      clearTimeout(timer)
      store.writeStatus(sub.id, { state: 'failed', error: String((e && e.message) || e).slice(0, 300) })
      resolve()
    })
    worker.on('exit', (code) => {
      if (done) return
      done = true
      clearTimeout(timer)
      if (code !== 0) {
        store.writeStatus(sub.id, { state: 'failed', error: '构建线程异常退出（code ' + code + '），多半是内存不够' })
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
