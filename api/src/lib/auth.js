/*
 * lib/auth.js —— 令牌签发与校验（HMAC-SHA256，无状态）
 *
 * 与旧后端**格式完全一致**：base64url(载荷).HMAC
 * 所以升级时老师/学生手上的旧令牌照样能用，不用重登。
 *
 * 为什么不做成 JWT：少一个依赖，payload 只有 classId/sid/name/role/exp，
 * HMAC + exp 已经够用；JWT 的多出来的东西（alg 协商、jwk）反而是攻击面。
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { config, getPassword } from '../config.js'

const revoked = new Map() // 指纹 → 到期时间（只是加速失败，安全边界在签名本身）

/*
 * L-01：撤销记录落盘。
 *
 * 原来只在内存里 —— 服务一重启，刚退出登录的令牌又能用了（直到 exp 过期）。
 * 存成 data/revoked-tokens.json：{ 指纹: 到期时间 }，只保留还没过期的。
 * 写失败不影响功能（内存里那份照样生效），启动时读一次。
 */
function revokedFile() {
  return path.join(config.dataDir, 'revoked-tokens.json')
}

function loadRevoked() {
  try {
    const f = revokedFile()
    if (!fs.existsSync(f)) return
    const obj = JSON.parse(fs.readFileSync(f, 'utf8'))
    const now = Date.now()
    for (const [k, exp] of Object.entries(obj || {})) {
      if (typeof exp === 'number' && exp > now) revoked.set(k, exp)
    }
  } catch (e) {
    /* 文件坏了当作没有（最多次日重登） */
  }
}

function saveRevoked() {
  try {
    const f = revokedFile()
    fs.mkdirSync(path.dirname(f), { recursive: true })
    const obj = {}
    const now = Date.now()
    for (const [k, exp] of revoked) if (exp > now) obj[k] = exp
    const tmp = f + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify(obj), 'utf8')
    fs.renameSync(tmp, f)
  } catch (e) {
    /* 写不进去不影响（内存里还有） */
  }
}

loadRevoked()

const b64 = (buf) =>
  Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

const fromB64 = (s) => {
  const t = String(s).replace(/-/g, '+').replace(/_/g, '/')
  return Buffer.from(t + '='.repeat((4 - (t.length % 4)) % 4), 'base64')
}

const sign = (payloadB64) => b64(crypto.createHmac('sha256', String(config.secret || '')).update(payloadB64).digest())

const fingerprint = (token) => crypto.createHash('sha256').update(String(token)).digest('hex').slice(0, 32)

/**
 * 教师口令的指纹（L-01）。
 *
 * 令牌里带一个 `pwv`；verify 时比对当前口令算出的指纹。
 * 改口令（routes/auth.js 的改密接口）后指纹立刻变 —— **旧令牌当场失效**，
 * 不用等 12 小时过期。只对教师令牌生效：
 * 学生改不改教师口令都不该影响正在做的作业。
 */
function passwordStamp() {
  return crypto
    .createHash('sha256')
    .update('pw:' + String(getPassword() || ''))
    .digest('hex')
    .slice(0, 16)
}

/** 发一个令牌（载荷里带 exp） */
export function issue(payload) {
  const body = Object.assign({}, payload)
  if (body.role === 'teacher' && !body.pwv) body.pwv = passwordStamp()
  body.exp = Date.now() + config.tokenHours * 3600 * 1000
  const data = b64(JSON.stringify(body))
  return data + '.' + sign(data)
}

/** 验令牌：签名不对 / 过期 / 已撤销 → null */
export function verify(token) {
  const t = String(token || '')
  const dot = t.lastIndexOf('.')
  if (dot <= 0) return null
  const data = t.slice(0, dot)
  const mac = t.slice(dot + 1)
  const expect = sign(data)
  if (mac.length !== expect.length) return null
  if (!crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(expect))) return null
  let body
  try {
    body = JSON.parse(fromB64(data).toString('utf8'))
  } catch (e) {
    return null
  }
  if (!body || !body.exp || body.exp < Date.now()) return null
  if (revoked.has(fingerprint(t))) return null
  /*
   * L-01：教师令牌绑定口令指纹 —— 改口令后旧令牌立刻失效。
   * 升级前的旧令牌没有 pwv，会在这里被判为无效（教师需重登一次）。
   */
  if (body.role === 'teacher' && body.pwv !== passwordStamp()) return null
  delete body.exp
  return body
}

/** 退出登录：把这个令牌拉黑（落盘，重启后一样有效） */
export function revoke(token) {
  const rec = verify(token)
  if (!rec) return
  revoked.set(fingerprint(token), Date.now() + config.tokenHours * 3600 * 1000)
  saveRevoked()
}

/** 教师口令比对（定长比较，防时序侧信道） */
export function checkPassword(pwd) {
  const a = Buffer.from(String(pwd || ''))
  const b = Buffer.from(String(config.teacherPassword || ''))
  if (a.length !== b.length) return false
  return crypto.timingSafeEqual(a, b)
}

/** 从请求头取令牌记录（Bearer xxx） */
export function fromRequest(req) {
  const raw = String(req.headers.authorization || '')
  const m = /^Bearer\s+(.+)$/i.exec(raw.trim())
  if (!m) return null
  return verify(m[1].trim())
}

setInterval(() => {
  const now = Date.now()
  let changed = false
  for (const [k, exp] of revoked) {
    if (exp < now) {
      revoked.delete(k)
      changed = true
    }
  }
  if (changed) saveRevoked()
}, 10 * 60 * 1000).unref()
