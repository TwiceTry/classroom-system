/*
 * lib/build-worker.js —— 独立子进程里跑「解压 + vite build」
 *
 * 为什么是**子进程**而不是 worker_threads（C-01 审计的「剩余项」）：
 *   worker_threads 与主进程同权限 —— 一旦学生代码通过任何路径被执行，
 *   它能读 data/config.json（含教师口令与 HMAC 密钥）、读 teach.db、写任何文件。
 *   子进程 + Node 权限模型（--permission/--experimental-permission）：
 *   只允许读「自己这棵树」和平台 node_modules，只允许写 src/dist，
 *   别的路径一律 ERR_ACCESS_DENIED —— 即使执行入口被重新打开也读不到敏感文件。
 *
 * 参数通过环境变量 TS_BUILD_JOB（base64 的 JSON）传进来：
 *   { subId, zips: [绝对路径], srcDir, distDir, webDir }
 *
 * 安全约定（见 docs/大作业预览-构建方案.md）：
 *   · 不跑 npm install          —— 所以 postinstall 不会执行
 *   · configFile: false         —— 所以学生的 vite.config.js 不会被读
 *   · 解压时跳过 node_modules / __MACOSX / .git，并校验路径不越界
 *   · 权限模型由 lib/build.js 在 fork 时通过 execArgv 注入
 */
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { extractTo } from './zipfile.js'

const job = JSON.parse(Buffer.from(String(process.env.TS_BUILD_JOB || ''), 'base64').toString('utf8') || '{}')
const { subId, zips, srcDir, distDir, webDir } = job

/** 解压时跳过的东西：装了依赖的包能有二十万条，白花时间 */
const SKIP_DIR = /(^|\/)(node_modules|__MACOSX|\.git)(\/|$)/i
const SKIP_FILE = /(^|\/)(\.DS_Store|Thumbs\.db|desktop\.ini)$/i

/* 进度 / 结果都走 IPC 发给父进程（fork 出来才有 process.send） */
const say = (stage, extra) => {
  try {
    process.send(Object.assign({ type: 'progress', stage }, extra || {}))
  } catch (e) {
    /* 父进程已经不在了 */
  }
}

/** 解压一个 zip 到 srcDir；返回解压了多少个文件（带条目数与总大小上限，防 zip 炸弹） */
function unzipTo(zipPath, destRoot) {
  let n = 0
  return extractTo(
    zipPath,
    (name) => {
      const clean = String(name).replace(/\\/g, '/')
      if (SKIP_DIR.test(clean) || SKIP_FILE.test(clean)) return null
      /* 路径越界：不止防 ../ 也要防绝对路径 */
      const target = path.resolve(destRoot, clean)
      const base = path.resolve(destRoot)
      if (target !== base && !target.startsWith(base + path.sep)) return null
      n++
      return target
    },
    { entries: 5000, maxBytes: 200 * 1024 * 1024 }
  ).then(() => n)
}

/**
 * 删掉学生包里会被「自动加载并执行」的配置文件。
 *
 * vite.config.* 已被 configFile:false 屏蔽，postcss 也改成内联空配置；
 * 这里再把这类文件从源码里删掉，防止将来 Vite 升级后某条隐式加载路径被重新打开。
 */
const CONFIG_FILES = /^(vite\.config|postcss\.config|babel\.config|tailwind\.config|eslint\.config|\.babelrc)\.(js|cjs|mjs|ts|json)$/i

function stripConfigFiles(dir, depth) {
  if (depth > 4) return
  let items = []
  try {
    items = fs.readdirSync(dir, { withFileTypes: true })
  } catch (e) {
    return
  }
  for (const it of items) {
    const p = path.join(dir, it.name)
    if (it.isDirectory()) {
      if (it.name === 'node_modules') continue
      stripConfigFiles(p, depth + 1)
    } else if (CONFIG_FILES.test(it.name)) {
      try {
        fs.rmSync(p, { force: true })
        say('strip-config', { name: it.name })
      } catch (e) {
        /* */
      }
    }
  }
}

/**
 * 有些 zip 外面包了一层目录（`my-project/index.html`），
 * 去掉它 —— 否则 vite 的 root 会指错地方。
 */
function flattenIfSingleDir(dir) {
  const items = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.name !== '__MACOSX')
  if (items.length !== 1 || !items[0].isDirectory()) return dir
  const inner = path.join(dir, items[0].name)
  /* 这一层里得有 index.html 或 package.json 才认 */
  if (!fs.existsSync(path.join(inner, 'index.html')) && !fs.existsSync(path.join(inner, 'package.json'))) return dir
  const tmp = dir + '__flat'
  fs.renameSync(inner, tmp)
  for (const f of fs.readdirSync(dir)) {
    if (f === items[0].name) continue
    fs.rmSync(path.join(dir, f), { recursive: true, force: true })
  }
  for (const f of fs.readdirSync(tmp)) fs.renameSync(path.join(tmp, f), path.join(dir, f))
  fs.rmSync(tmp, { recursive: true, force: true })
  return dir
}

/** 这个项目要不要走 vite build（还是纯静态直接拷） */
function needsBuild(dir) {
  if (fs.existsSync(path.join(dir, 'package.json'))) return true
  const walk = (d, depth) => {
    if (depth > 3) return false
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === 'node_modules') continue
      if (e.isDirectory()) {
        if (walk(path.join(d, e.name), depth + 1)) return true
      } else if (/\.vue$/i.test(e.name) || /\.(jsx|tsx|ts)$/i.test(e.name)) {
        return true
      }
    }
    return false
  }
  return walk(dir, 0)
}

/** 纯静态（或自带 dist）：把要预览的那份东西拷进 dist */
function copyStatic(from, to) {
  /* 不用 fs.cpSync：这个平台在深层/大量目录上会把整个进程带走（0xC0000409），自己写递归 */
  const max = 20000
  let copied = 0
  const walk = (src, dst) => {
    if (copied >= max) return
    let items = []
    try {
      items = fs.readdirSync(src, { withFileTypes: true })
    } catch (e) {
      return
    }
    fs.mkdirSync(dst, { recursive: true })
    for (const it of items) {
      if (copied >= max) return
      const s = path.join(src, it.name)
      const d = path.join(dst, it.name)
      if (SKIP_DIR.test('/' + it.name) || SKIP_FILE.test('/' + it.name)) continue
      if (it.isDirectory()) walk(s, d)
      else if (it.isFile()) {
        try {
          fs.copyFileSync(s, d)
          copied++
        } catch (e) {
          /* */
        }
      }
    }
  }
  fs.rmSync(to, { recursive: true, force: true })
  fs.mkdirSync(to, { recursive: true })
  walk(from, to)
}

/**
 * 只允许 import 项目目录（srcDir）与平台自己的 node_modules。
 *
 * 没有这一层，学生可以在入口里写 `import x from '../../../config.json?raw'`，
 * 把服务器文件内容打进构建产物 —— vite.build 不会限制 root 之外的相对路径。
 */
function sandboxImportGuard(allowedRoots) {
  const roots = allowedRoots.map((r) => path.resolve(r))
  const allowed = (abs) => {
    const p = path.resolve(abs)
    return roots.some((r) => p === r || p.startsWith(r + path.sep))
  }
  return {
    name: 'sandbox-import-guard',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      if (source.startsWith('\0')) return null
      const res = await this.resolve(source, importer, Object.assign({}, options, { skipSelf: true }))
      if (res && !res.external && res.id && !res.id.startsWith('\0')) {
        const clean = res.id.split('?')[0]
        if (path.isAbsolute(clean) && !allowed(clean)) {
          throw new Error('不允许引用项目目录之外的路径：' + clean)
        }
      }
      return res
    },
  }
}

async function run() {
  const t0 = Date.now()
  fs.rmSync(srcDir, { recursive: true, force: true })
  fs.rmSync(distDir, { recursive: true, force: true })
  fs.mkdirSync(srcDir, { recursive: true })
  fs.mkdirSync(distDir, { recursive: true })

  /* ① 解压 */
  say('unzip')
  let files = 0
  for (const z of zips) {
    files += await unzipTo(z, srcDir)
  }
  if (!files) throw new Error('这个 zip 是空的（或者里面全是 node_modules）')
  flattenIfSingleDir(srcDir)
  /* 删掉会被自动加载执行的配置文件（vite/postcss/babel…），只留纯源码 */
  stripConfigFiles(srcDir, 0)

  /* ② 是网站吗（有没有 index.html） */
  const hasIndex = fs.existsSync(path.join(srcDir, 'index.html'))
  if (!hasIndex) {
    throw new Error(
      '这个 zip 里没有 index.html —— 不是能直接打开看的网站项目。' +
        '（预览的是「打开就能跑的网页」，不是文档或素材包）'
    )
  }

  /* ③ 自带 dist/ 的：直接用那份，别重复构建 */
  const ownDist = path.join(srcDir, 'dist')
  if (fs.existsSync(path.join(ownDist, 'index.html'))) {
    say('dist-provided')
    copyStatic(ownDist, distDir)
    return { engine: 'dist', files, ms: Date.now() - t0 }
  }

  /* ④ 纯静态（没 .vue 没 package.json）：不用构建，直接拷 */
  if (!needsBuild(srcDir)) {
    say('static')
    copyStatic(srcDir, distDir)
    return { engine: 'static', files, ms: Date.now() - t0 }
  }

  /* ⑤ vite build —— 用平台自己的 vite + vue（学生项目里没有 node_modules） */
  say('build')
  const NM = path.join(webDir, 'node_modules').replace(/\\/g, '/')
  const viteEntry = pathToFileURL(path.join(NM, 'vite/dist/node/index.js')).href
  const vuePluginEntry = pathToFileURL(path.join(NM, '@vitejs/plugin-vue/dist/index.mjs')).href
  const vite = await import(viteEntry)
  const vueMod = await import(vuePluginEntry)
  const vue = vueMod.default || vueMod

  await vite.build({
    /*
     * 关键：configFile: false
     * 学生项目里如果有 vite.config.js，**不读它** —— 那文件会被 vite require/import，
     * 等于执行学生写的代码。用我们自己的空配置就没事。
     */
    configFile: false,
    /*
     * 关键二：css.postcss 给内联对象（哪怕空插件）时，Vite 会跳过
     * postcss-load-config，不再去学生 project root 里找 postcss.config.js 加载执行。
     * 只靠 configFile:false 挡不住这条路（审计报告 C-01）。
     */
    css: { postcss: { plugins: [] } },
    root: srcDir,
    /*
     * 显式给 server.fs.allow。
     * 不给的话 vite 会调 searchForWorkspaceRoot(root) —— 从 root 一路往上爬
     * 找 package.json / lockfile（会去读 data/、项目根那些被权限模型禁止的路径），
     * 权限模型直接 ERR_ACCESS_DENIED。给了之后它就不爬了。
     */
    server: { fs: { allow: [srcDir] } },
    /*
     * base 必须是相对路径。
     * 预览挂在 /api/project-preview/<提交id>/<key>/ 下面，
     * vite 默认 base:'/' 会把资源写成 `/assets/index-xxx.js` ——
     * 浏览器去根路径拿，404，页面一片空白（白屏，还没报错提示）。
     * './' 表示「index.html 在哪，资源就在它旁边」。
     */
    base: './',
    plugins: [sandboxImportGuard([srcDir, path.join(webDir, 'node_modules')]), vue()],
    resolve: {
      alias: {
        /* 共享 runtime：学生项目不带 node_modules，用平台这一份 */
        vue: path.join(NM, 'vue/dist/vue.runtime.esm-bundler.js'),
        'vue-router': path.join(NM, 'vue-router/dist/vue-router.js'),
      },
    },
    build: {
      outDir: distDir,
      emptyOutDir: true,
      /* 预览是内网看，不追求极限压缩 —— 关掉 sourcemap 免得产物太大 */
      sourcemap: false,
    },
    logLevel: 'silent',
  })

  if (!fs.existsSync(path.join(distDir, 'index.html'))) {
    throw new Error('构建完了但没有产出 index.html —— 检查一下项目的入口（应该是根目录 index.html）')
  }
  return { engine: 'vite', files, ms: Date.now() - t0 }
}

/** 把结果发回父进程并退出（esbuild 的子进程可能挂着事件循环，不等它） */
function finish(msg) {
  try {
    process.send(msg, () => process.exit(0))
  } catch (e) {
    process.exit(0)
  }
  /* 兜底：IPC 发不出去也别挂着 */
  const t = setTimeout(() => process.exit(0), 2000)
  if (t.unref) t.unref()
}

run()
  .then((r) => finish({ type: 'done', ok: true, engine: r.engine, files: r.files, ms: r.ms }))
  .catch((e) => {
    /* vite 的错误很长（带 ANSI 色码），截一段给人看 */
    const msg = String((e && e.message) || e).replace(/\u001b\[[0-9;]*m/g, '').slice(0, 600)
    finish({ type: 'done', ok: false, error: msg })
  })
