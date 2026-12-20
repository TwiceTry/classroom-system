/*
 * routes/projectpreview.js —— 大作业「提交后预览」
 *
 * 三条路：
 *   GET  /api/project-preview/:subId/:key/*       静态资源（预览 iframe 加载的）
 *   POST /api/projects/:id/build/:sid             触发 / 重来一次构建
 *   GET  /api/projects/:id/build-status/:sid      构建状态
 *
 * 为什么预览走「key 而不是登录令牌」：
 *   预览是 <iframe sandbox="allow-scripts">，**不带 allow-same-origin** ——
 *   那是一个不透明源，浏览器不会给这种源发 cookie，也读不到 localStorage。
 *   所以"带令牌"这条路走不通。
 *   改成每个提交一个随机 previewKey 放在 URL 里；服务端只比对 key。
 *   知道 URL 的人能看 = 可接受（同班同学本来就知道作业题目）。
 *   换来的是作品跑在 opaque origin 里，**碰不到主站的 cookie / 令牌 / 接口**。
 */
import fs from 'node:fs'
import path from 'node:path'
import { requireAuth } from '../plugins/auth.js'
import { badRequest, notFound, forbidden } from '../lib/errors.js'
import * as repo from '../lib/repo.js'
import * as store from '../lib/buildstore.js'
import * as build from '../lib/build.js'

/** 常见扩展名 → Content-Type（预览只是静态资源，够用就行） */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
}

const mimeOf = (p) => MIME[path.extname(p).toLowerCase()] || 'application/octet-stream'

/** 这位用户能看 / 能建这个提交吗（老师随便，学生只能看自己的） */
function allowed(sub, user) {
  if (!sub || !user) return false
  if (user.role === 'teacher') return true
  return String(sub.sid) === String(user.sid) && String(sub.classId) === String(user.classId)
}

/** 给浏览器直接看的错误页（iframe 里显示） */
function page(title, text) {
  return (
    '<!doctype html><meta charset="utf-8"><title>' +
    title +
    '</title>' +
    '<div style="font:14px/1.7 system-ui;padding:32px;color:#4a5560">' +
    '<h3 style="margin:0 0 8px;color:#1f2937">' +
    title +
    '</h3><p style="margin:0">' +
    text +
    '</p></div>'
  )
}

export default async function projectPreviewRoutes(app) {
  /* ---------------- 预览：静态资源 ---------------- */

  app.get('/api/project-preview/:subId/:key/*', async (req, reply) => {
    const { subId, key } = req.params
    let rel = req.params['*'] || ''
    if (!rel) rel = 'index.html'

    const st = store.readStatus(subId)
    if (!st || st.state !== 'ok') {
      return reply.code(404).type('text/html; charset=utf-8').send(page('还没有可以预览的构建', '这个提交还没有构建产物。'))
    }
    if (!st.previewKey || String(st.previewKey) !== String(key)) {
      return reply.code(403).type('text/html; charset=utf-8').send(page('这个预览链接不对', '链接里的 key 和构建记录对不上。'))
    }

    /* 目录穿越：distFile 里已经 resolve 校验过 */
    let full = store.distFile(subId, rel)
    /* SPA history 路由：找不到文件、又没有扩展名 → 回退 index.html */
    if (!full && !path.extname(rel)) full = store.distFile(subId, 'index.html')
    if (!full) {
      return reply.code(404).type('text/plain; charset=utf-8').send('404 ' + rel)
    }
    return reply
      .code(200)
      .headers({
        'Content-Type': mimeOf(full),
        /*
         * 必须给 CORS 头。
         *
         * 预览跑在 sandbox="allow-scripts"（**没有 allow-same-origin**）的 iframe 里，
         * 那是不透明源。而 vite 生成的 <script type="module" crossorigin>
         * 会带 CORS 校验 —— 服务端不回 Access-Control-Allow-Origin，
         * 浏览器就直接拒绝加载，页面一片空白（控制台一句 CORS 报错都没有）。
         *
         * `*` 是安全的：这里只发学生自己交的静态产物，不涉及任何登录态。
         */
        'Access-Control-Allow-Origin': '*',
        /*
         * 预览页必须强制进沙箱：iframe 里虽然已经 sandbox，但「新窗口打开」会在
         * 主站同源下执行学生 JS —— 一次点击就能读 localStorage 里的教师令牌。
         * 加了这个响应头后，无论在 iframe 还是新标签页，都是不透明源：
         * 读不到同源存储、也拿不到任何登录态。（模块脚本仍需上面的 CORS 头。）
         */
        'Content-Security-Policy': 'sandbox allow-scripts allow-forms allow-modals',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        /* 产物文件名带哈希 → 可以缓存；index.html 不缓存（重建后要立刻生效） */
        'Cache-Control': /index\.html?$/i.test(full) ? 'no-store' : 'public, max-age=3600',
      })
      .send(fs.createReadStream(full))
  })

  /* ---------------- 构建状态 ---------------- */

  app.get('/api/projects/:id/build-status/:sid', { preHandler: requireAuth() }, async (req) => {
    const t = req.user
    const sub = repo.submissionById(req.params.sid)
    if (!sub) throw notFound('提交记录不存在')
    if (!allowed(sub, t)) throw forbidden('只能看自己的提交')

    const st = store.readStatus(sub.id) || { state: 'none' }
    return {
      subId: sub.id,
      state: st.state || 'none',
      error: st.error || '',
      engine: st.engine || '',
      ms: st.ms || 0,
      stage: st.stage || '',
      /* 只在 ok 的时候给预览地址（路径里带 key） */
      previewUrl: st.state === 'ok' && st.previewKey ? '/api/project-preview/' + sub.id + '/' + st.previewKey + '/' : '',
    }
  })

  /* ---------------- 触发构建（学生 / 老师都能点） ---------------- */

  app.post('/api/projects/:id/build/:sid', { preHandler: requireAuth() }, async (req) => {
    const t = req.user
    const sub = repo.submissionById(req.params.sid)
    if (!sub) throw notFound('提交记录不存在')
    if (!allowed(sub, t)) throw forbidden('只能构建自己的提交')
    if (String(sub.assignmentId) !== String(req.params.id)) throw badRequest('这份提交不属于这次作业')

    const a = repo.getAssignment(req.params.id)
    if (!a) throw notFound('作业不存在')
    if (a.kind !== 'project') throw badRequest('只有大作业有「构建预览」')

    const r = build.rebuild(sub)
    return { ok: true, queued: r.queued, reason: r.reason || '' }
  })
}
