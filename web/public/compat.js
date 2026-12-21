/*
 * public/compat.js —— 浏览器兼容性检测（必须在任何 module / 框架代码之前跑）
 *
 * 原来内联在 index.html 的 <head> 里；为了上 CSP（不要内联脚本）挪到这里，
 * 同时让浏览器能缓存它。**必须是 ES5**（var / function / 没有箭头函数和模板字符串）——
 * 因为浏览器如果连这些都不支持，它根本执行不到这段代码，页面就白屏了。
 *
 * 结果挂在 window.__compat 上，供 main.js 与兜底页使用。
 */
;(function () {
  var MIN_CHROME = 109
  var ua = navigator.userAgent || ''
  var m = /(Chrome|Chromium|Edg|CriOS)\/(\d+)/.exec(ua)
  var major = m ? parseInt(m[2], 10) : 0
  var family = m ? m[1] : ''
  var isIE = /MSIE |Trident\//.test(ua)

  // 缺了就直接打不开的（必需）
  var REQUIRED = [
    ['模块脚本（type="module"）', function () { return 'noModule' in HTMLScriptElement.prototype }],
    ['网络请求 fetch', function () { return typeof fetch === 'function' }],
    ['Promise', function () { return typeof Promise === 'function' }],
    ['requestAnimationFrame', function () { return typeof requestAnimationFrame === 'function' }],
    ['WebSocket（课堂状态同步 / 投屏）', function () { return typeof WebSocket === 'function' }],
    ['Canvas 2D（投屏画面）', function () { return !!document.createElement('canvas').getContext('2d') }],
    ['ResizeObserver（自适应布局）', function () { return typeof ResizeObserver === 'function' }],
    ['IntersectionObserver', function () { return typeof IntersectionObserver === 'function' }],
    ['CSS Grid 布局', function () { return !!window.CSS && CSS.supports && CSS.supports('display', 'grid') }],
    ['CSS 变量', function () { return !!window.CSS && CSS.supports && CSS.supports('color', 'var(--x)') }],
    ['本地存储 localStorage', function () { return !!window.localStorage }],
    ['Map / Set（ES6）', function () { return typeof Map === 'function' && typeof Set === 'function' }],
    ['Object.assign', function () { return typeof Object.assign === 'function' }],
    ['String.prototype.padStart', function () { return typeof ''.padStart === 'function' }],
    ['Array.prototype.includes', function () { return typeof [].includes === 'function' }],
    ['Element.closest', function () { return typeof Element.prototype.closest === 'function' }]
  ]

  // 缺了只是某个功能不能用的（降级，不拦）
  var OPTIONAL = [
    ['屏幕共享 getDisplayMedia（老师投屏画面）', function () { return !!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia) }],
    ['全屏 API（投屏全屏）', function () { return !!(document.documentElement.requestFullscreen || document.documentElement.webkitRequestFullscreen) }],
    ['BroadcastChannel（多窗口消息）', function () { return typeof BroadcastChannel === 'function' }],
    ['clipboard（复制报错信息）', function () { return !!(navigator.clipboard && navigator.clipboard.writeText) }]
  ]

  function probe(list) {
    var missing = []
    for (var i = 0; i < list.length; i++) {
      var row = list[i]
      var ok = false
      try {
        ok = !!row[1]()
      } catch (e) {
        ok = false
      }
      if (!ok) missing.push(row[0])
    }
    return missing
  }

  var missing = probe(REQUIRED)
  var degraded = probe(OPTIONAL)
  var level = 'ok'
  var reasons = []

  if (isIE) {
    level = 'block'
    reasons.push('这是 IE 内核浏览器，本系统不支持')
  } else if (missing.length) {
    level = 'block'
    reasons.push('缺少 ' + missing.length + ' 项必要的浏览器能力')
  } else if (!major) {
    // 认不出内核（国产壳 / 太老）：特性都过了就不拦，只记一笔
    level = 'ok'
  } else if (major < MIN_CHROME) {
    // 特性齐全、只是版本偏低：放进来，但在页面顶部挂一条提示（可以点「仍然使用」关掉），
    // 因为「能不能打开」由特性决定，版本只是我们给的基线参考
    level = 'warn'
    reasons.push('浏览器内核 ' + family + ' ' + major + '，低于课堂基线 ' + MIN_CHROME)
  }

  window.__compat = {
    level: level,
    reasons: reasons,
    missing: missing,
    degraded: degraded,
    browser: family ? family + ' ' + major : ua.slice(0, 60),
    major: major,
    minChrome: MIN_CHROME,
    ua: ua
  }
  try {
    document.documentElement.className += level === 'ok' ? ' cok' : ' cblock'
  } catch (e) {}
})()
