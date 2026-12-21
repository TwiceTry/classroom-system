/*
 * public/compat-fallback.js —— 浏览器太旧时的兜底提示页
 *
 * 原来内联在 index.html 的 <body> 里（在 module 脚本之前执行）；为了上 CSP 挪到外部文件。
 * 检测结果为 block 时把 #app 换成提示页。
 * 样式全部用 JS 注入内联（此时外部 CSS 还没加载/可能加载不出来），
 * 并且只用老浏览器也认的属性。
 */
;(function () {
  var c = window.__compat || { level: 'ok' }
  if (c.level !== 'block') return

  var MIN = c.minChrome || 109
  var missing = c.missing || []
  var degraded = c.degraded || []

  var rows = ''
  for (var i = 0; i < missing.length; i++) {
    rows += '<li>' + missing[i] + '</li>'
  }

  var html =
    '<div id="cfb">' +
    '<div class="cfb-card">' +
    '<div class="cfb-head"><span class="cfb-ico">!</span>' +
    '<div><h1>这台电脑的浏览器太旧，打不开课堂系统</h1>' +
    '<p>本系统按 <b>Chrome ' + MIN + '</b> 及以上设计，' +
    '低于这个版本的浏览器缺少必要能力，页面会白屏或错位。</p></div></div>' +
    (c.reasons && c.reasons.length ? '<p class="cfb-why">' + c.reasons.join('；') + '</p>' : '') +
    (rows ? '<p class="cfb-sub">缺少这些能力：</p><ul class="cfb-list">' + rows + '</ul>' : '') +
    '<p class="cfb-sub">现在用的浏览器</p>' +
    '<p class="cfb-browser">' + (c.browser || '未知') + '</p>' +
    '<div class="cfb-actions">' +
    '<a class="cfb-btn" href="/download/chrome109" id="cfb-dl">下载 Chrome ' + MIN + '（绿色版）</a>' +
    '<button class="cfb-btn ghost" id="cfb-more">看详细信息</button>' +
    '</div>' +
    '<p class="cfb-tip" id="cfb-tip">下载后解压到任意目录，双击 <code>chrome.exe</code> 打开本系统即可；' +
    '不需要安装，也不影响电脑上原有的浏览器。</p>' +
    '<div class="cfb-more" id="cfb-more-box" style="display:none">' +
    '<p><b>把这段发给老师，方便排查：</b></p>' +
    '<textarea readonly rows="4">' +
    ('浏览器：' + (c.browser || '未知') + '\n需要：Chrome ' + MIN + '+\n缺少：' + (missing.join('、') || '(无)') + '\n降级：' + (degraded.join('、') || '(无)') + '\nUA：' + (c.ua || '')) +
    '</textarea></div>' +
    (degraded.length ? '<p class="cfb-tip">另外这几项不支持，对应功能会用不了：' + degraded.join('、') + '</p>' : '') +
    '</div></div>'

  var style =
    'html,body{margin:0;padding:0;background:#f2f4f7;}' +
    '#cfb{min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;box-sizing:border-box;' +
    'font-family:"Microsoft YaHei","PingFang SC",Arial,sans-serif;color:#26313d;}' +
    '.cfb-card{background:#fff;border:1px solid #dde3ea;border-radius:10px;box-shadow:0 6px 24px rgba(20,40,70,.08);' +
    'max-width:640px;width:100%;padding:22px 24px 18px;}' +
    '.cfb-head{display:flex;gap:12px;align-items:flex-start;}' +
    '.cfb-ico{flex:0 0 26px;width:26px;height:26px;line-height:26px;text-align:center;border-radius:50%;' +
    'background:#fdecea;color:#b3261e;font-weight:700;font-size:15px;}' +
    '.cfb-card h1{font-size:17px;margin:2px 0 6px;}' +
    '.cfb-card p{margin:4px 0;font-size:13px;line-height:1.7;color:#40505f;}' +
    '.cfb-why{background:#fff8e6;border-left:3px solid #e0a300;padding:6px 10px;border-radius:3px;margin-top:10px !important;}' +
    '.cfb-sub{margin-top:14px !important;color:#6b7785 !important;font-size:12px !important;}' +
    '.cfb-list{margin:4px 0 0 18px;padding:0;font-size:13px;color:#40505f;}' +
    '.cfb-list li{margin:2px 0;}' +
    '.cfb-browser{font-family:Consolas,monospace;font-size:12.5px;color:#26313d !important;}' +
    '.cfb-actions{display:flex;gap:10px;margin:16px 0 6px;flex-wrap:wrap;}' +
    '.cfb-btn{display:inline-block;background:#1a6fa8;color:#fff;text-decoration:none;border:none;cursor:pointer;' +
    'padding:9px 16px;border-radius:5px;font-size:13.5px;font-family:inherit;}' +
    '.cfb-btn:hover{background:#155a8a;}' +
    '.cfb-btn.ghost{background:#fff;color:#1a6fa8;border:1px solid #b9cfe0;}' +
    '.cfb-btn.ghost:hover{background:#f4f9fd;}' +
    '.cfb-tip{color:#6b7785 !important;font-size:12px !important;}' +
    '.cfb-tip code{background:#f2f5f8;padding:1px 4px;border-radius:3px;}' +
    '.cfb-more{margin-top:10px;}' +
    '.cfb-more textarea{width:100%;box-sizing:border-box;font-family:Consolas,monospace;font-size:11.5px;' +
    'border:1px solid #dde3ea;border-radius:4px;padding:8px;color:#40505f;}'

  var st = document.createElement('style')
  st.type = 'text/css'
  if (st.styleSheet) st.styleSheet.cssText = style
  else st.appendChild(document.createTextNode(style))
  document.getElementsByTagName('head')[0].appendChild(st)

  document.body.innerHTML = html

  var more = document.getElementById('cfb-more')
  if (more) {
    more.onclick = function () {
      var box = document.getElementById('cfb-more-box')
      box.style.display = box.style.display === 'none' ? 'block' : 'none'
    }
  }

  // 下载链接：优先问服务端有没有本机绿色版，没有就用配置里的外链
  try {
    if (typeof fetch === 'function') {
      fetch('/api/compat')
        .then(function (r) { return r.json() })
        .then(function (j) {
          var a = document.getElementById('cfb-dl')
          if (!a || !j) return
          if (j.downloadUrl) a.setAttribute('href', j.downloadUrl)
          // 按钮上带体积、title 上是真实文件名（带 109 版本号），老师能核对
          if (j.filename) {
            a.innerHTML = '下载 Chrome ' + MIN + '（绿色版' + (j.sizeMB ? ' · ' + j.sizeMB + 'MB' : '') + '）'
            a.setAttribute('title', j.filename)
          }
          if (!j.available && !j.downloadUrl) {
            a.style.display = 'none'
            var tip = document.getElementById('cfb-tip')
            if (tip) tip.innerHTML = j.contact || '请向任课老师索取 Chrome ' + MIN + ' 绿色版。'
          } else if (j.tip) {
            // exe：双击运行；zip：解压后双击 chrome.exe —— 由服务端按实际文件类型给
            var tip2 = document.getElementById('cfb-tip')
            if (tip2) tip2.innerHTML = j.tip
          }
        })
        .catch(function () {})
    }
  } catch (e) {}
})()
