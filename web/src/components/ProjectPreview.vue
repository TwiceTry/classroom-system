<template>
  <!--
    大作业「看效果」——学生/老师都能用（同一套接口、同一个 iframe）

    iframe 是 sandbox="allow-scripts"，**故意不加 allow-same-origin**：
    学生作品里的 JS 跑在不透明源里，读不到主站的 localStorage / 令牌，
    fetch('/api/...') 也会被当成跨源请求挡掉。
    （不加这个 sandbox 的话，一份作业就能把别人的成绩读出来。）
  -->
  <button class="btn mini" :title="tip" @click="open">看效果</button>

  <Teleport to="body">
    <div v-if="shown" class="mask pv-mask" @click.self="close">
      <div class="modal pv-modal">
        <div class="modal-head">
          <h3>
            预览效果
            <span class="pv-sub">{{ subTitle }}</span>
          </h3>
          <span class="spacer"></span>
          <!-- 换个窗口打开：手机/小屏上弹层太窄，全屏看更舒服 -->
          <a
            v-if="state === 'ok' && previewUrl"
            class="btn mini"
            :href="previewUrl"
            target="_blank"
            rel="noopener"
            title="在新窗口里打开（不受弹层大小限制）"
          >新窗口打开</a>
          <button class="btn mini" @click="reload">重新构建</button>
          <button class="btn mini" @click="close">关闭</button>
        </div>

        <div class="modal-body pv-body">
          <!-- 构建失败：把 vite 的原话给出来 -->
          <div v-if="state === 'failed'" class="pv-msg">
            <b>构建没成功</b>
            <p class="pv-err">{{ error }}</p>
            <p class="dim mini">
              常见的几种：项目里用了平台没装的 npm 包（只支持 vue / vue-router）；
              没有根目录 <code>index.html</code>；入口写的是 <code>src/main.ts</code> 但没装 TypeScript。
            </p>
            <button class="btn mini" :disabled="busy" @click="startBuild">{{ busy ? '排队中…' : '再试一次' }}</button>
          </div>

          <!-- 没有构建 / 正在构建 -->
          <div v-else-if="state !== 'ok'" class="pv-msg">
            <p v-if="state === 'none'"><b>还没构建过</b></p>
            <p v-else><b>{{ state === 'queued' ? '排队中…' : '正在构建…' }}</b></p>
            <p v-if="state !== 'none'" class="dim mini">{{ stageText }}</p>
            <p v-else class="dim mini">把这次提交的 zip 拿来 build 一份，好了就能在这里看效果。</p>
            <button v-if="state === 'none'" class="btn mini" :disabled="busy" @click="startBuild">
              {{ busy ? '排队中…' : '开始构建' }}
            </button>
          </div>

          <iframe
            v-else
            class="pv-frame"
            :src="previewUrl"
            sandbox="allow-scripts"
            :title="subTitle"
          ></iframe>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup>
/*
 * 大作业提交的「预览效果」
 *
 * 状态机（和 api/src/lib/buildstore.js 里的 build.json 对齐）：
 *   none → queued → building → ok | failed
 *
 * 构建是**后台排队**跑的 —— 提交那一下只是排队，真正 build 要几秒。
 * 所以这里打开弹层先查一次状态，如果还在跑就轮询到出结果（最多 90 秒）。
 */
import { computed, onUnmounted, ref } from 'vue'
import { api } from '../api'

const props = defineProps({
  /* 这次大作业（assignment）的 id */
  assignmentId: { type: String, required: true },
  /* 这份提交（submission）的 id */
  subId: { type: String, required: true },
  /* 这份提交里的文件名列表（有 .zip 才显示按钮） */
  files: { type: Array, default: () => [] },
  /* 标题里那行小字（谁的作品） */
  subTitle: { type: String, default: '' },
})

/** 没有 zip 就没得预览 —— 按钮整个不显示 */
const hasZip = computed(() => (props.files || []).some((f) => /\.zip$/i.test(String(f))))
const tip = computed(() => (hasZip.value ? '把这个 zip 构建一下，看看跑起来什么效果' : '这次提交里没有 zip，看不了效果'))

const shown = ref(false)
const state = ref('none')
const error = ref('')
const stage = ref('')
const previewUrl = ref('')
const busy = ref(false)
let timer = null

const stageText = computed(() => {
  const m = { unzip: '正在解压…', build: '正在打包…', static: '正在整理文件…', 'dist-provided': '用包里自带的 dist…' }
  return m[stage.value] || '稍等…'
})

/** 查一次状态；返回是否已经到终态 */
async function check() {
  try {
    const r = await api.get('/api/projects/' + encodeURIComponent(props.assignmentId) + '/build-status/' + encodeURIComponent(props.subId))
    state.value = r.state || 'none'
    error.value = r.error || ''
    stage.value = r.stage || ''
    previewUrl.value = r.previewUrl || ''
    return r.state === 'ok' || r.state === 'failed' || r.state === 'none'
  } catch (e) {
    error.value = e.message
    state.value = 'failed'
    return true
  }
}

/** 打开弹层：先看状态，还在跑就轮询 */
async function open() {
  shown.value = true
  state.value = 'none'
  const done = await check()
  if (!done) poll()
}

function poll() {
  stopPoll()
  let n = 0
  timer = setInterval(async () => {
    n++
    const done = await check()
    /* 最多等 90 秒（build 一般 3 秒，但大的项目会久） */
    if (done || n > 75) stopPoll()
  }, 1200)
}

function stopPoll() {
  if (timer) {
    clearInterval(timer)
    timer = null
  }
}

/** 触发一次构建（重新构建也走这个） */
async function startBuild() {
  if (busy.value) return
  busy.value = true
  try {
    await api.post('/api/projects/' + encodeURIComponent(props.assignmentId) + '/build/' + encodeURIComponent(props.subId), {})
    state.value = 'queued'
    poll()
  } catch (e) {
    error.value = e.message
    state.value = 'failed'
  } finally {
    busy.value = false
  }
}

const reload = () => startBuild()

function close() {
  shown.value = false
  stopPoll()
}

onUnmounted(stopPoll)
</script>

<style scoped>
.pv-mask {
  /* 弹层比其他 modal 高一点，预览要看全 */
  z-index: 80;
}
.pv-modal {
  width: 92vw;
  max-width: 1100px;
  max-height: 92vh;
}
.pv-sub {
  margin-left: 8px;
  font-size: var(--fs-sm);
  font-weight: 400;
  color: var(--dim);
}
.pv-body {
  display: flex;
  flex-direction: column;
  min-height: 0;
  padding: var(--sp-3);
  overflow: auto;
}
.pv-frame {
  width: 100%;
  height: 70vh;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: #fff;
}
.pv-msg {
  padding: var(--sp-4) var(--sp-2);
  font-size: var(--fs-md);
  color: #4a5560;
}
.pv-msg b {
  display: block;
  margin-bottom: 8px;
  font-size: var(--fs-lg);
  color: #1f2937;
}
.pv-err {
  margin: 8px 0;
  padding: var(--sp-2);
  border-radius: var(--r-sm);
  background: #fdf2f2;
  color: #a12a2a;
  font-size: var(--fs-sm);
  word-break: break-word;
  white-space: pre-wrap;
  max-height: 180px;
  overflow: auto;
}

@media (max-width: 720px) {
  .pv-modal {
    width: 100%;
    max-height: 94vh;
  }
  .pv-frame {
    height: 62vh;
  }
}
</style>
