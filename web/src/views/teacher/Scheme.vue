<template>
  <!-- ws：中栏是「考核项 + 配置」两栏，右栏是变更日志（has-right 由 PageShell 按插槽自动加） -->
  <PageShell body-class="ws">
    <template #head>
      <PageHead @reload="reloadScheme">
        <template #title>考核方案</template>
        <template #sub>有哪些考核项、各占多少分、用哪条规则、哪个模块开着，都在这里改；保存后全站生效（导航、评分表、入口一起变）</template>
        <!--
          专属区：这份考核方案自己的操作。
          刷新走通用区的「↻」（各页可以注册只重拉数据的做法，见 PageHead 的 @reload）。
        -->
        <template #right>
          <span v-if="raw" class="tag" :class="raw.version > 1 ? 'ok' : 'mute'">v{{ raw.version }}</span>
          <span v-if="dirty" class="dim mini">有未保存的改动</span>
          <button class="btn mini" :disabled="loading || !dirty" title="丢掉这次改动，回到上次保存的样子" @click="revert">
            还原
          </button>
          <button class="btn mini" :disabled="loading || previewing" title="按新方案算一遍，和现在对比" @click="openPreview">
            试算
          </button>
          <!--
            下载 / 导入一周用不到一次，收进「⋯」。
            原来六个控件挤一行，1440 宽下就折行了，页头比别的页高 20px。
          -->
          <details class="menu">
            <summary class="btn mini" title="下载 / 导入方案文件">⋯</summary>
            <div class="menu-body col">
              <button
                class="btn mini"
                @click="downloadScheme"
                title="下载当前方案（scheme.json，可跨机器 / 跨课程复用）"
              >
                ⤓ 下载方案
              </button>
              <button
                class="btn mini"
                @click="openIO"
                title="导入一份 scheme.json：先看差异，再决定覆盖 / 保留 / 另存"
              >
                ⤒ 导入方案
              </button>
            </div>
          </details>
          <button class="btn primary" :disabled="loading || saving || !dirty" @click="save">
            {{ saving ? '保存中…' : '保存' }}
          </button>
        </template>
      </PageHead>
    </template>

    <!--
      当前课程条。
      以前「课程：xxx」是页头标题旁边一个小标签，很容易漏看 ——
      而这一页所有改动都只影响那门课，改错课是最贵的错误。
      改成和考勤 / 互动 / 班级管理一致的 .card.bar，把上下文摆成第一条。
    -->
    <div v-if="raw" class="card bar course-bar">
      <span class="dim">当前课程</span>
      <b class="cname">{{ courseName || '（未命名）' }}</b>
      <span class="dim mini">改的只是这门课的考核方案</span>
      <span class="spacer"></span>
      <span class="dim mini">
        {{ raw.items.length }} 个考核项 · 合计 {{ raw.totalFull }} 分 · v{{ raw.version }}
      </span>
    </div>

    <p v-if="error" class="hint err">{{ error }}</p>
    <div v-if="errors.length" class="hint err">
      <b>方案有问题，先改完再保存：</b>
      <ul>
        <li v-for="e in errors" :key="e">{{ e }}</li>
      </ul>
    </div>
    <div v-if="warnings.length" class="hint warn">
      <b>提示：</b>
      <ul>
        <li v-for="w in warnings" :key="w">{{ w }}</li>
      </ul>
    </div>

    <div v-if="!raw" class="card empty">正在读取方案…</div>

    <div v-else class="editor">
      <!-- 左：考核项 -->
      <section class="card list">
        <CardHead>
          <template #title>考核项 · {{ raw.items.length }}</template>
          <template #meta><span class="mini" :class="{ off: Math.abs(mainSum - raw.totalFull) > 0.01 }">合计 {{ mainSum }} / {{ raw.totalFull }}</span></template>
        </CardHead>

        <ul class="items">
          <li
          v-for="(it, i) in raw.items"
          :key="it.key"
          :class="{ on: it.key === curKey }"
          @click="curKey = it.key"
          >
          <div class="itop">
            <b class="ellip">{{ it.name }}</b>
            <span class="tag" :class="it.extra ? 'mute' : ''">{{ it.full }} 分</span>
            <span v-if="it.module && it.module.enabled" class="tag ok">模块</span>
          </div>
          <div class="isub">
            <span class="dim mini">{{ ruleName(it.rule.type) }}</span>
            <span class="spacer"></span>
            <!-- 学生端可见性：占一个固定宽度的槽（没有学生入口的项留空），
                 所以右边这组按钮在所有行里都对齐，不会因为有没有眼睛而左右漂 -->
            <span class="eye-slot">
              <button
                v-if="showEye(it)"
                class="eye"
                :class="{ off: isHidden(it.key) }"
                :title="isHidden(it.key) ? '学生端已收起（点一下放出来）' : '学生端可见（点一下收起来）'"
                @click.stop="onToggleEye(it.key)"
              >
                <Icon :name="isHidden(it.key) ? 'eye-off' : 'eye'" :size="16" />
              </button>
            </span>
            <button class="mini-btn" title="上移" :disabled="i === 0" @click.stop="move(i, -1)">↑</button>
            <button class="mini-btn" title="下移" :disabled="i === raw.items.length - 1" @click.stop="move(i, 1)">↓</button>
            <button class="mini-btn danger" title="删除" @click.stop="removeItem(i)">×</button>
          </div>
        </li>
      </ul>

      <div class="addrow">
        <button class="btn mini" @click="addItem">＋ 加一项</button>
        <span class="dim mini">key 一旦有分数就不能改</span>
      </div>

      <div class="globals">
        <label class="field inline">
          <span>方案名</span>
          <input v-model="raw.name" class="input" />
        </label>
        <label class="field inline">
          <span>总满分</span>
          <input v-model.number="raw.totalFull" class="input" type="number" min="1" style="width: 78px" />
        </label>
        <label class="field inline">
          <span>及格线</span>
          <input v-model.number="raw.passLine" class="input" type="number" min="0" style="width: 78px" />
        </label>
        <label class="field inline">
          <span>总评封顶</span>
          <input v-model.number="raw.cap" class="input" type="number" min="1" style="width: 78px" />
        </label>
      </div>
    </section>

    <!-- 右：选中项 -->
    <section v-if="cur" class="card detail">
      <CardHead>
        <template #title>{{ cur.name || '（未命名）' }}</template>
        <template #meta><span class="dim mini mono">{{ cur.key }}</span></template>
      </CardHead>

      <div class="grid2">
        <label class="field">
          <span>名称（评分表列头）</span>
          <input v-model="cur.name" class="input" />
        </label>
        <label class="field">
          <span>简称（流水里显示）</span>
          <input v-model="cur.short" class="input" placeholder="留空 = 用名称" />
        </label>
        <label class="field field-sm">
          <span>满分</span>
          <input v-model.number="cur.full" class="input" type="number" min="0" step="0.5" />
        </label>
        <label class="field">
          <span>采集方式（这一项在哪个页面录分）</span>
          <select v-model="cur.form" class="select">
            <option v-for="f in forms" :key="f.key" :value="f.key">
              {{ f.name }}<template v-if="f.hint"> · {{ f.hint }}</template>
            </option>
          </select>
        </label>
      </div>
      <p class="dim mini" :style="{ margin: '6px 0 0', color: formOk ? '' : '#c0392b' }">{{ formHint }}</p>

      <label class="check">
        <input v-model="cur.extra" type="checkbox" />
        这是加分项（计入总分，但不参与总满分合计、总评封顶）
      </label>

      <!-- 规则 + 参数 -->
      <h4>计分规则</h4>
      <div class="grid2">
        <label class="field">
          <span>规则</span>
          <select v-model="cur.rule.type" class="select" @change="onRuleChange">
            <option v-for="r in rules" :key="r.type" :value="r.type">{{ r.name }}</option>
          </select>
        </label>
        <p class="rulehint dim mini">{{ ruleDesc }}</p>
      </div>

      <div v-if="ruleSchema.length" class="params">
        <div v-for="f in ruleSchema" :key="f.key" class="pf">
          <label class="field">
            <span>{{ f.label || f.key }}<em v-if="f.hint" class="dim"> · {{ f.hint }}</em></span>

            <input
            v-if="f.type === 'number'"
            v-model.number="params[f.key]"
            class="input"
            type="number"
            :min="f.min"
            :max="f.max"
            />
            <input v-else-if="f.type === 'string'" v-model="params[f.key]" class="input" />

            <!-- 嵌套对象（考勤的归零规则）：可能没有，未设置时不能直接读它的子字段 -->
            <div v-else-if="f.type === 'object'" class="subfields">
              <template v-if="params[f.key]">
                <label v-for="sf in f.fields" :key="sf.key" class="field inline">
                  <span>{{ sf.label }}</span>
                  <input
                  v-model="params[f.key][sf.key]"
                  class="input"
                  :type="sf.type === 'number' ? 'number' : 'text'"
                  style="width: 110px"
                  />
                </label>
                <button class="btn mini" @click="params[f.key] = undefined">清空（不需要这条规则）</button>
              </template>
              <template v-else>
                <span class="dim mini">未启用{{ f.optional ? '（可选）' : '' }}</span>
                <button class="btn mini" @click="enableObj(f)">启用</button>
              </template>
            </div>

            <!-- 等级表 -->
            <div v-else-if="f.type === 'grades'" class="tbl">
              <div v-for="(g, gi) in params[f.key]" :key="gi" class="trow">
                <input v-model="g.key" class="input" placeholder="A" style="width: 58px" />
                <input v-model="g.label" class="input" placeholder="A（100）" />
                <input v-model.number="g.factor" class="input" type="number" step="0.05" min="0" max="1" style="width: 84px" />
                <button class="mini-btn danger" @click="params[f.key].splice(gi, 1)">×</button>
              </div>
              <button class="btn mini" @click="params[f.key].push({ key: '', label: '', factor: 0.8 })">＋ 加等级</button>
            </div>

            <!-- 量规维度 -->
            <div v-else-if="f.type === 'dims'" class="tbl">
              <div v-for="(d, di) in params[f.key]" :key="di" class="trow">
                <input v-model="d.key" class="input" placeholder="func" style="width: 84px" />
                <input v-model="d.name" class="input" placeholder="功能完整" />
                <input v-model.number="d.full" class="input" type="number" min="0" step="0.5" style="width: 84px" />
                <button class="mini-btn danger" @click="params[f.key].splice(di, 1)">×</button>
              </div>
              <div class="trow">
                <button class="btn mini" @click="params[f.key].push({ key: '', name: '', full: 5 })">＋ 加维度</button>
                <span class="dim mini">维度合计 {{ dimSum }}</span>
              </div>
            </div>
          </label>
        </div>
      </div>

      <label class="field" style="margin-top: 10px">
        <span>
          说明（学生/老师在表单里看到的提示）
          <em class="mini hint-tip">可以用变量，改分值 / 改参数时说明会自动跟着变</em>
        </span>
        <textarea v-model="cur.hint" class="textarea" rows="2" placeholder="例：默认全勤 {start} 分；缺勤每次扣 {perAbsent} 分"></textarea>
      </label>
      <p class="dim mini hint-preview">
        预览：<b>{{ hintPreview || '（空）' }}</b>
      </p>
      <p class="dim mini hint-vars">
        可用变量：<code v-for="v in hintVars" :key="v" @click="insertVar(v)">{{ '{' + v + '}' }}</code>
      </p>

      <!-- 模块 -->
      <h4>模块（学生端入口）</h4>
      <label class="check">
        <input v-model="cur.module.enabled" type="checkbox" />
        启用这个模块（关掉后：导航、抽屉入口、接口同时消失）
      </label>
      <p
        v-if="cur.module.enabled && cur.form !== 'attendance' && cur.form !== 'manual'"
        class="dim mini"
        style="margin-top: 6px"
      >
        学生端要不要看到这个入口，点这一项右边的小眼睛就能切（左侧栏菜单项上的小眼睛是同一个状态）；
        它不写进方案，所以不动方案版本、也不影响计分。
      </p>
      <div v-if="cur.module.enabled" class="grid2" style="margin-top: 8px">
        <label class="field">
          <span>模块名称（导航文字）</span>
          <input v-model="cur.module.title" class="input" :placeholder="cur.name" />
        </label>
        <label class="field">
          <span>学生交什么</span>
          <select v-model="cur.module.submit" class="select">
            <option value="code">改代码 + 跑渲染（代码练习那套）</option>
            <option value="files">说明 + 链接 + 附件</option>
          </select>
        </label>
      </div>

      <details class="adv">
        <summary>高级：快捷按钮（presets，JSON）</summary>
        <textarea v-model="presetText" class="textarea" rows="6" spellcheck="false" @change="applyPresets"></textarea>
      </details>
    </section>

    <section v-else class="card detail empty">左边选一个考核项来改。</section>
    </div>

    <!--
      右栏：变更日志。
      原来贴在最底部 —— 配置表单本身就有一屏多高，要滚到底才看得到
      「上一次谁改了什么」。而改配置的时候恰恰最想知道「这个值是怎么变成现在这样的」，
      所以挪到右栏常驻：改一项、存一次，右边立刻多一条。
    -->
    <template #right>
      <section v-if="raw && raw.changes && raw.changes.length" class="card">
        <CardHead>
          <template #title>变更日志</template>
          <template #meta><span class="dim mini">{{ raw.changes.length }} 次</span></template>
        </CardHead>
        <ul class="log">
          <li v-for="(c, i) in raw.changes.slice().reverse()" :key="i">
            <span class="when">{{ when(c.at) }}</span>
            <b>{{ c.by }}</b>
            <span v-if="c.note" class="note">{{ c.note }}</span>
            <span class="dim mini">{{ (c.summary || []).join('；') || '（无分值变化）' }}</span>
          </li>
        </ul>
      </section>
    </template>


    <!-- 试算对比 -->
    <div v-if="previewing" class="mask" @click.self="previewing = false">
    <div class="modal wide">
      <div class="modal-head">
        <h3>试算对比 · 用现有数据跑一遍</h3>
        <button class="btn mini" style="margin-left: auto" @click="previewing = false">关闭</button>
      </div>
      <div class="modal-body">
        <div class="row">
          <select v-model="previewClass" class="select" @change="runPreview">
            <option value="">选一个班级</option>
            <option v-for="c in classes" :key="c.id" :value="c.id">{{ c.name }}（{{ c.studentCount ?? c.count ?? '' }} 人）</option>
          </select>
          <span v-if="previewData" class="dim mini">{{ previewData.className }} · {{ previewData.count }} 人</span>
        </div>

        <div v-if="previewLoading" class="empty">正在算…</div>
        <template v-else-if="previewData">
          <div class="cmp">
            <div class="cmpcol">
              <span class="dim mini">改动前（当前方案 v{{ raw.version }}）</span>
              <b>{{ previewData.before.avg }}</b>
              <span class="dim mini">及格率 {{ previewData.before.passRate }}%</span>
            </div>
            <div class="arrow">→</div>
            <div class="cmpcol after">
              <span class="dim mini">改动后</span>
              <b>{{ previewData.after.avg }}</b>
              <span class="dim mini">及格率 {{ previewData.after.passRate }}%</span>
            </div>
          </div>

          <p class="dim mini" style="margin: 10px 0 4px">变化最大的人（前 12）</p>
          <DataTable
            :columns="moveCols"
            :rows="previewData.moves"
            row-key="sid"
            max-height="34vh"
            :empty="'没人变化（这次改动不影响现有数据）'"
          >
            <template #cell-sid="{ row }"><span class="mono">{{ row.sid }}</span></template>
            <template #cell-delta="{ row }">
              <span :class="row.delta > 0 ? 'ok' : 'bad'">{{ row.delta > 0 ? '+' : '' }}{{ row.delta }}</span>
            </template>
          </DataTable>
        </template>
      </div>
      <div class="modal-foot">
        <span class="spacer"></span>
        <button class="btn" @click="previewing = false">再改改</button>
        <button class="btn primary" :disabled="saving" @click="save">保存方案</button>
      </div>
    </div>
    </div>

    <!-- 导入方案：先看差异，再决定怎么用 -->
    <ImportDialog
      v-model="io.open"
      title="导入方案"
      :file-name="io.file"
      accept=".json"
      :busy="io.busy"
      :error="io.err"
      :has-report="!!io.report"
      pick-text="⤒ 选择 scheme.json"
      :template-label="'⤓ 没有文件？下载本机方案当模板'"
      :template-disabled="!scheme.loaded"
      template-hint="方案没有「空模板」——模板就是一份方案本身，把本机这份存下来改好再导回来即可。"
      :confirm-text="io.busy ? '导入中…' : io.mode === 'keep' ? '仍然关闭' : '确认导入'"
      :confirm-disabled="!io.report || io.report.diff.same || !io.report.ok"
      foot-hint="只导方案，不动讲义 / 名单 / 记分"
      wide
      @pick="onIOFile"
      @template="downloadScheme"
      @confirm="applyIO"
    >
      <template #report>
        <div v-if="io.report" class="sio">
          <div class="sio-row">
            <span class="sio-k">本机</span>
            <span><b>{{ io.report.current.name }}</b> · v{{ io.report.current.version }} · {{ io.report.current.totalFull }} 分 · {{ io.report.current.items }} 项</span>
          </div>
          <div class="sio-row">
            <span class="sio-k">文件</span>
            <span><b>{{ io.report.incoming.name || '(未命名)' }}</b> · {{ io.report.incoming.totalFull }} 分 · {{ io.report.incoming.items }} 项</span>
          </div>

          <div v-if="io.report.diff.same" class="hint ok" style="margin-top: 8px">两份方案完全一致，不需要导入。</div>
          <template v-else>
            <div class="sio-list">
              <div v-for="c in io.report.diff.changed" :key="'c' + c.key" class="sio-item">
                <span class="tag mute">改</span>
                <span>{{ c.name }}</span>
                <span class="dim mini">{{ c.fields.map((f) => sioFieldText(f)).join('、') }}</span>
              </div>
              <div v-for="a in io.report.diff.added" :key="'a' + a.key" class="sio-item">
                <span class="tag ok">增</span>
                <span>{{ a.name }}</span>
                <span class="dim mini">{{ a.full }} 分</span>
              </div>
              <div v-for="r in io.report.diff.removed" :key="'r' + r.key" class="sio-item">
                <span class="tag mute">删</span>
                <span>{{ r.name }}</span>
                <span class="dim mini">{{ r.full }} 分</span>
              </div>
              <div v-for="t in io.report.diff.top" :key="'t' + t.field" class="sio-item">
                <span class="tag mute">改</span>
                <span>{{ sioTopText(t.field) }}</span>
                <span class="dim mini">{{ t.from }} → {{ t.to }}</span>
              </div>
            </div>

            <div v-if="io.report.warnings.length" class="hint warn" style="margin-top: 8px">
              <b>注意：</b>
              <ul><li v-for="w in io.report.warnings" :key="w">{{ w }}</li></ul>
            </div>

            <div v-if="io.report.errors.length" class="hint err" style="margin-top: 8px">
              <b>这份方案校验不过，不能导入：</b>
              <ul><li v-for="e in io.report.errors" :key="e">{{ e }}</li></ul>
            </div>

            <div class="row" style="margin-top: 10px">
              <label class="check"><input v-model="io.mode" type="radio" value="use" /> 用文件里的（覆盖本机，版本 +1）</label>
              <label class="check"><input v-model="io.mode" type="radio" value="keep" /> 保留本机（不导入）</label>
              <label class="check"><input v-model="io.mode" type="radio" value="copy" /> 另存为新方案（两套并存）</label>
            </div>
          </template>
        </div>
      </template>
    </ImportDialog>

    <Toast :text="toast" @close="toast = ''" />
  </PageShell>
</template>

<script setup>
/*
 * 教师端「考核方案」编辑器
 *
 * 设计取舍：
 *   · 规则只让老师调参数（表单按 RULES 的 schema 自动渲染），不给写公式 ——
 *     成绩要能被解释、能被单测，自定义表达式做不到这两点；
 *   · 保存前可以「试算对比」：用当前班级的真实数据把改动前后各算一遍，
 *     平均分、及格率、变化最大的人一目了然，改错了当场看得见；
 *   · 每次保存自动 +1 版本并追加变更日志（谁、何时、改了哪几项）；
 *   · 分值随时能改（不锁时间），要留档就点「结课归档」（还是回 http 接口）。
 */
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { api, download, getCourse } from '../../api'
import Toast from '../../components/Toast.vue'
import { loadScheme, scheme } from '../../utils/scheme'
import { when } from '../../utils/time'
import PageHead from '../../components/PageHead.vue'
import DataTable from '../../components/DataTable.vue'
import CardHead from '../../components/CardHead.vue'
import PageShell from '../../components/PageShell.vue'
import Icon from '../../components/Icon.vue'
import ImportDialog from '../../components/ImportDialog.vue'
import { isHidden, loadStuVis, toggleStuVis } from '../../utils/stuvis'

const raw = ref(null)
const savedRaw = ref('')
const rules = ref([])
const forms = ref([])
const errors = ref([])
const warnings = ref([])
const error = ref('')
const toast = ref('')
const loading = ref(false)
const saving = ref(false)
const curKey = ref('')
const courseName = ref('')
const presetText = ref('')

const classes = ref([])
const previewing = ref(false)

/* ---------------- 方案单独导入 / 导出 ---------------- */

const io = reactive({ open: false, mode: 'use', file: '', raw: null, report: null, err: '', busy: false })

const SIO_FIELD = { name: '名称', full: '满分', form: '交什么', rule: '计分规则', module: '模块', order: '顺序' }
const SIO_TOP = { name: '方案名称', totalFull: '总满分', passLine: '及格线', cap: '封顶' }

function sioFieldText(f) {
  const label = SIO_FIELD[f.field] || f.field
  if (f.field === 'full') return label + ' ' + f.from + ' → ' + f.to
  if (f.field === 'order') return '顺序 ' + f.from + ' → ' + f.to
  return label + '变了'
}

function sioTopText(field) {
  return SIO_TOP[field] || field
}

/** 下载当前方案（原样 scheme.json） */
function downloadScheme() {
  download('/api/scheme/export.json', 'scheme.json')
}

function openIO() {
  io.open = true
  io.mode = 'use'
  io.file = ''
  io.raw = null
  io.report = null
  io.err = ''
}

/** 选文件 → 干跑（只算差异，不写盘）。文件由 ImportDialog 的隐藏 input emit 过来 */
async function onIOFile(f) {
  if (!f) return
  io.err = ''
  io.report = null
  let parsed = null
  try {
    parsed = JSON.parse(await f.text())
  } catch (err) {
    io.err = '这不是合法 JSON：' + err.message
    return
  }
  io.file = f.name
  io.raw = parsed
  io.busy = true
  try {
    const res = await api.post('/api/scheme/inspect', { raw: parsed })
    io.report = res
    if (!res.ok) io.mode = 'keep'
  } catch (err) {
    io.err = err.message
  } finally {
    io.busy = false
  }
}

/** 确认导入 */
async function applyIO() {
  if (!io.report || !io.raw) return
  io.busy = true
  io.err = ''
  try {
    const res = await api.post('/api/scheme/apply?mode=' + io.mode, { raw: io.raw })
    if (res.mode === 'keep') toast.value = '已保留本机方案，没有改动'
    else if (res.mode === 'copy') toast.value = '已另存为新方案 ' + res.savedId + '（v' + res.version + '）'
    else toast.value = '方案已导入 · v' + res.version
    io.open = false
    await load()
  } catch (err) {
    io.err = err.message
  } finally {
    io.busy = false
  }
}

/* 试算对比表 */
const moveCols = [
  { key: 'sid', label: '学号' },
  { key: 'name', label: '姓名' },
  { key: 'before', label: '改动前', num: true },
  { key: 'after', label: '改动后', num: true },
  { key: 'delta', label: '变化', num: true },
]
const previewClass = ref('')
const previewData = ref(null)
const previewLoading = ref(false)

const dirty = computed(() => !!raw.value && JSON.stringify(raw.value) !== savedRaw.value)

const cur = computed(() => (raw.value ? raw.value.items.find((i) => i.key === curKey.value) || null : null))
const params = computed(() => (cur.value ? cur.value.rule.params || (cur.value.rule.params = {}) : {}))

/*
 * 采集方式的说明与「未设置」提示。
 *
 * 这个字段不是可有可无的装饰：它决定这一项在**哪个页面**录分
 * （考勤页 / 互动页 / 作业批阅 / 大作业量规 / 机试试卷）。
 * 留空时服务端会兜底成 manual（课堂互动），但那是隐式的 ——
 * 老师看不出「我这一项其实被当成互动了」，所以这里显式说出来。
 */
const formOk = computed(() => {
  const c = cur.value
  if (!c) return true
  return forms.value.some((f) => f.key === c.form)
})
const formHint = computed(() => {
  const c = cur.value
  if (!c) return ''
  const f = forms.value.find((x) => x.key === c.form)
  if (!f) {
    return '⚠ 这一项还没设置采集方式。保存后会按「课堂互动」处理（在互动页加减分），' +
      '但如果你想要的是作业批阅 / 机试 / 大作业，必须在这里选对，否则录分页面会不对。'
  }
  return f.name + '：' + (f.hint || '')
})

const ruleSchema = computed(() => {
  const r = rules.value.find((x) => x.type === (cur.value && cur.value.rule.type))
  return (r && r.schema) || []
})
const ruleDesc = computed(() => {
  const r = rules.value.find((x) => x.type === (cur.value && cur.value.rule.type))
  return r ? r.desc : ''
})
const mainSum = computed(() =>
  raw.value ? raw.value.items.filter((i) => !i.extra).reduce((s, i) => s + (Number(i.full) || 0), 0) : 0
)
/* ---------- 说明模板：{full} {perAbsent} {zeroRule.count} … ---------- */

/** 与服务端 scheme.hintContext 同口径：把「考核项 + 当前参数」摊成上下文 */
function hintCtx(item, p, totalFull) {
  const n = (v, d) => (v === undefined || v === null || v === '' ? d : Number(v) || 0)
  const dims = Array.isArray(p.dims) ? p.dims : []
  const grades = Array.isArray(p.grades) ? p.grades : []
  const rawFull = n(p.rawFull, 100) || 100
  const factor = p.factor === undefined ? (Number(item.full) || 0) / rawFull : Number(p.factor) || 0
  const lateFactor = p.lateFactor === undefined ? 1 : Number(p.lateFactor)
  return Object.assign({}, p, {
    key: item.key,
    name: item.name,
    short: item.short || item.name,
    full: item.full,
    start: p.start === undefined ? item.full : n(p.start, 0),
    perAbsent: n(p.perAbsent, 2),
    perLate: n(p.perLate, 1),
    gradesText: grades.map((g) => g.label || g.name || g.key).join(' / ') || 'A / B / C',
    latePercent: Math.round(lateFactor * 100),
    skipText: n(p.skipWorst, 0) > 0 ? '，去掉最差 ' + n(p.skipWorst, 0) + ' 次' : '',
    dimsText: dims.map((d) => (d.name || d.key) + ' ' + (d.full === undefined ? '' : d.full)).join(' + '),
    dimsSum: dims.reduce((s2, d) => s2 + (Number(d.full) || 0), 0),
    rawFull,
    factorPercent: Math.round(factor * 1000) / 10,
    hitText: p.perHitMax ? '（单次最多 ' + n(p.perHitMax, 0) + ' 分）' : '',
    cap: raw.value ? raw.value.cap : 100,
  })
}

/** 把模板里的 {变量} 换掉；不认识的变量原样留着，好看出写错 */
function fillHint(text, ctx) {
  if (!text) return ''
  return String(text).replace(/\{([A-Za-z0-9_.]+)\}/g, (m, key) => {
    let cur2 = ctx
    for (const seg of String(key).split('.')) {
      if (cur2 === undefined || cur2 === null) return m
      cur2 = cur2[seg]
    }
    return cur2 === undefined || cur2 === null ? m : String(cur2)
  })
}

const hintPreview = computed(() => {
  if (!cur.value || !raw.value) return ''
  return fillHint(cur.value.hint, hintCtx(cur.value, params.value, raw.value.totalFull))
})

/** 这个考核项当前能用哪些变量（参数名 + 常用派生值） */
const hintVars = computed(() => {
  if (!cur.value) return []
  const base = ['full', 'name', 'start', 'cap']
  // 只列「标量」参数：数组（等级表 / 量规）和对象（归零规则）单独处理或跳过
  const extra = Object.keys(params.value || {}).filter((k) => {
    const v = params.value[k]
    return v !== null && typeof v !== 'object'
  })
  const derived = ['perAbsent', 'perLate', 'gradesText', 'latePercent', 'skipText', 'dimsText', 'dimsSum', 'rawFull', 'factorPercent', 'hitText']
  const nest = []
  if (params.value && params.value.zeroRule && typeof params.value.zeroRule === 'object') {
    for (const k of Object.keys(params.value.zeroRule)) nest.push('zeroRule.' + k)
  }
  return Array.from(new Set([].concat(base, extra, derived, nest))).slice(0, 14)
})

/** 点变量就插到光标处 */
function insertVar(name) {
  if (!cur.value) return
  cur.value.hint = (cur.value.hint || '') + '{' + name + '}'
}

const dimSum = computed(() => {
  const d = params.value.dims || []
  return d.reduce((s, x) => s + (Number(x.full) || 0), 0)
})

onMounted(async () => {
  await load()
  loadStuVis(getCourse(), true) // 小眼睛的状态（学生端可见性）
})

/* ---- 考核项上的小眼睛：学生端菜单显不显示这一项 ---- */

/** 只有「模块开着、而且学生端有入口」的项才给眼睛（考勤 / 互动只有教师端） */
function showEye(it) {
  if (!it || !it.module || !it.module.enabled) return false
  return it.form !== 'attendance' && it.form !== 'manual'
}

function onToggleEye(key) {
  toggleStuVis(key, isHidden(key)).catch(() => {
    /* store 已回滚，错误在 stuvis.err */
  })
}

watch(cur, (v) => {
  if (v) presetText.value = JSON.stringify(v.presets || [], null, 0)
})

/**
 * 页头那个通用「↻」落到这一页时走这里。
 *
 * 这一页有「未保存的改动」：直接重读会把它冲掉，而且没有任何提示 ——
 * 老师改了半天考核项，手滑点一下刷新就全没了。所以先问一句。
 * 这就是「各页注册自己的重载」的意义：页面知道自己有什么怕丢。
 */
function reloadScheme() {
  if (dirty.value && !window.confirm('有未保存的改动，重新读取会丢掉它们。继续？')) return
  load()
}

async function load() {
  loading.value = true
  error.value = ''
  try {
    // 先认一下「当前是哪门课的方案」，避免改错课还不知道
    try {
      const cs = await api.get('/api/courses')
      const want = getCourse()
      const hit = (cs.items || []).find((c) => c.id === want) || (cs.items || []).find((c) => !c.archived)
      courseName.value = hit ? hit.name : ''
    } catch (e) {
      courseName.value = ''
    }
    const res = await api.get('/api/scheme')
    if (!res.raw) throw new Error('方案文件读不出来，请检查 data/schemes/')
    raw.value = normalize(res.raw)
    savedRaw.value = JSON.stringify(res.raw)
    rules.value = res.rules || []
    forms.value = res.forms || []
    errors.value = res.errors || []
    warnings.value = res.warnings || []
    curKey.value = (raw.value.items[0] || {}).key || ''
    const boot = await api.get('/api/classes')
    classes.value = (boot.items || []).map((c) => ({ id: c.id, name: c.name, count: c.count || c.studentCount || 0 }))
  } catch (e) {
    error.value = e.message
  } finally {
    loading.value = false
  }
}

/** 补全缺省字段，保证编辑器里 v-model 不会碰到 undefined */
function normalize(r) {
  const out = JSON.parse(JSON.stringify(r))
  out.items = (out.items || []).map((it, i) => {
    it.rule = it.rule || { type: 'acc', params: {} }
    it.rule.params = it.rule.params || {}
    it.module = it.module || { enabled: false, title: '', submit: 'files' }
    it.order = it.order === undefined ? i + 1 : it.order
    it.extra = !!it.extra
    it.form = it.form || 'manual'
    if (it.rule.type === 'avg' && !Array.isArray(it.rule.params.grades)) it.rule.params.grades = []
    if (it.rule.type === 'rubric' && !Array.isArray(it.rule.params.dims)) it.rule.params.dims = []
    return it
  })
  return out
}

function ruleName(type) {
  const r = rules.value.find((x) => x.type === type)
  return r ? r.name : type
}

/** 按 schema 给一个嵌套对象参数填默认值（归零规则这类） */
function enableObj(f) {
  if (!params.value || !f) return
  const o = {}
  for (const sf of f.fields || []) {
    if (sf.defaultValue !== undefined) o[sf.key] = sf.defaultValue
  }
  params.value[f.key] = o
}

function onRuleChange() {
  // 换规则就重置参数，免得带着上一条规则的字段（服务端也会校验）
  if (!cur.value) return
  const t = cur.value.rule.type
  const sch = ((rules.value.find((r) => r.type === t) || {}).schema) || []
  const p = {}
  /*
   * 先按 schema 的 defaultValue 铺一遍。
   * 以前只给几个特例赋值（avg/rubric/raw/start），其余字段全靠用户自己填 ——
   * 输入框绑的是 undefined，看着是空的，而且切几次规则再切回来，
   * 像「缺勤一次扣」「最低分」这种就没值了。
   */
  for (const f of sch) {
    if (f.type === 'object') continue // 可选嵌套对象不自动创建，界面上点「启用」
    if (f.defaultValue !== undefined) p[f.key] = f.defaultValue
  }
  if (t === 'avg' && !p.grades) p.grades = [{ key: 'A', label: 'A（100）', factor: 1 }]
  if (t === 'rubric' && !p.dims) p.dims = [{ key: 'd1', name: '维度一', full: cur.value.full }]
  if (t === 'raw') p.rawFull = p.rawFull === undefined ? 100 : p.rawFull
  // 起始分默认等于本项满分（全勤就是满分 / 从零累加时通常是 0，按 schema 默认值走）
  if ((t === 'base' || t === 'acc') && p.start === undefined) p.start = cur.value.full
  cur.value.rule.params = p
}

function move(i, d) {
  const list = raw.value.items
  const j = i + d
  if (j < 0 || j >= list.length) return
  const tmp = list[i]
  list[i] = list[j]
  list[j] = tmp
  list.forEach((it, k) => (it.order = k + 1))
}

function addItem() {
  const n = raw.value.items.length + 1
  const key = 'item' + n
  raw.value.items.push({
    key,
    name: '新考核项',
    short: '',
    full: 10,
    order: n,
    form: 'graded',
    extra: false,
    rule: { type: 'avg', params: { grades: [{ key: 'A', label: 'A（100）', factor: 1 }, { key: 'B', label: 'B（80）', factor: 0.8 }], lateFactor: 1 } },
    hint: '',
    presets: [],
    reasonRequired: true,
    reasonLabel: '原因 / 说明',
    module: { enabled: false, title: '', submit: 'files' },
  })
  curKey.value = key
}

function removeItem(i) {
  const it = raw.value.items[i]
  if (!window.confirm('删掉「' + it.name + '」？\n\n已记的分不会消失，但这一项不再计入总分（想临时停用可以只关模块）。')) return
  raw.value.items.splice(i, 1)
  raw.value.items.forEach((x, k) => (x.order = k + 1))
  if (curKey.value === it.key) curKey.value = (raw.value.items[0] || {}).key || ''
}

function applyPresets() {
  if (!cur.value) return
  try {
    const v = presetText.value.trim() ? JSON.parse(presetText.value) : []
    if (!Array.isArray(v)) throw new Error('应该是数组')
    cur.value.presets = v
    toast.value = '快捷按钮已更新'
  } catch (e) {
    toast.value = '快捷按钮 JSON 不合法：' + e.message
  }
}

function revert() {
  if (!window.confirm('放弃这次改动，回到已保存的版本？')) return
  load()
}

async function save() {
  if (!raw.value) return
  saving.value = true
  try {
    const res = await api.patch('/api/scheme', { raw: raw.value })
    errors.value = []
    warnings.value = res.warnings || []
    // PATCH 回版本号与这一条变更：就地合进来（否则页头的 v 号不刷新）。
    // 兼容两种形状：顶层 version/change，或包在 scheme 里。
    const newVer = res.version !== undefined ? res.version : res.scheme && res.scheme.version
    raw.value.version = newVer
    if (res.change) raw.value.changes = (raw.value.changes || []).concat([res.change])
    savedRaw.value = JSON.stringify(raw.value)
    await loadScheme(true) // 导航、评分表立刻按新方案
    toast.value = '已保存 · v' + (newVer === undefined ? '?' : newVer) + '（导航与评分表已同步）'
    previewing.value = false
  } catch (e) {
    error.value = e.message
    toast.value = '保存失败：' + e.message
  } finally {
    saving.value = false
  }
}

async function openPreview() {
  previewing.value = true
  if (!previewClass.value && classes.value.length) previewClass.value = classes.value[0].id
  if (previewClass.value) await runPreview()
}

async function runPreview() {
  if (!previewClass.value || !raw.value) return
  previewLoading.value = true
  previewData.value = null
  try {
    previewData.value = await api.post('/api/scheme/preview', { classId: previewClass.value, raw: raw.value })
  } catch (e) {
    toast.value = e.message
  } finally {
    previewLoading.value = false
  }
}
</script>

<style scoped>
/*
 * .ellip 在 flex 行里必须能缩。
 * 它自带 width:100%（为了单行省略号），进了 flex 行就变成「先占满一行」，
 * 后面的 tag 只能往外挤 —— 于是 itop 撑到 478px，整张卡 530px，右边被裁。
 */
@media (max-width: 720px) {
  .itop .ellip,
  .isub .ellip {
    width: auto;
    flex: 1 1 0;
    min-width: 0;
  }
  /* 兜底：任何卡片都不许超出内容区 */
  .card.list,
  .items,
  .items > li {
    max-width: 100%;
    box-sizing: border-box;
  }
}

/* 窄屏：卡片与考核项不要超出屏幕宽度 */
@media (max-width: 720px) {
  .card.list,
  .items,
  .items > li {
    max-width: 100%;
    min-width: 0;
  }
  .card-head {
    flex-wrap: wrap;
    row-gap: 8px;
  }
  .itop,
  .isub {
    flex-wrap: wrap;
    row-gap: 4px;
  }
}

/* 当前课程条：和考勤 / 互动 / 班级管理那条 bar 一个样子 */
.course-bar {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  flex-wrap: wrap;
  margin-bottom: 12px;
}
.course-bar .cname {
  font-size: var(--fs-md);
  font-weight: 600;
  color: #1f2d3d;
}

/* 考核项右边的「学生端可见」小眼睛 */
/* 眼睛的固定槽：有眼睛没眼睛都占同样宽，保证右边那组按钮每行都对齐 */
.eye-slot {
  flex: 0 0 22px;
  width: 22px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  margin-right: 1px;
}

/* 和 ↑ ↓ × 同一套外观（边框 / 圆角 / 高度一致），一眼看出它也是按钮 */
.eye {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 20px;
  padding: 0;
  border: 1px solid var(--line);
  border-radius: var(--r-sm);
  background: var(--card);
  color: #55636f;
  cursor: pointer;
}

.eye:hover {
  border-color: #93b4f7;
  background: #f2f6ff;
  color: #1f2a33;
}

/* 已收起：琥珀描边 + 淡黄底 —— 和「可见」的灰蓝拉开距离，扫一眼就知道哪几项被收了 */
.eye.off {
  border-color: #e6cf9a;
  background: #fff8e9;
  color: #a5670a;
}

.eye.off:hover {
  border-color: #d9a441;
  background: #fff3dd;
  color: #8a5306;
}

/* 方案导入报告 */
.sio {
  border: 1px solid var(--line);
  border-left: 3px solid #2f7d92;
  border-radius: var(--r-md);
  background: #f8fbfd;
  padding: 8px var(--sp-2);
  margin: var(--sp-2);
}

.sio-row {
  display: flex;
  gap: var(--sp-2);
  align-items: baseline;
  padding: 2px 0;
}

.sio-k {
  flex: 0 0 42px;
  color: #6b7785;
  font-size: var(--fs-sm);
}

.sio-list {
  margin-top: 8px;
  border-top: 1px dashed var(--line);
  padding: var(--sp-2);
}

.sio-item {
  display: flex;
  gap: 8px;
  align-items: baseline;
  padding: 3px 0;
  flex-wrap: wrap;
}

.hint-tip {
  margin: var(--sp-2);
  color: #1d4ed8;
  font-style: normal;
}

.hint-preview {
  margin: 4px 0 0;
  padding: 4px 8px;
  background: #f8fafc;
  border-left: 3px solid #cbd5e1;
  line-height: 1.7;
}

.hint-vars {
  margin: 4px 0 0;
  line-height: 2;
}

.hint-vars code {
  display: inline-block;
  margin: var(--sp-2);
  padding: 1px var(--sp-1);
  background: #eef2ff;
  border: 1px solid #dbe2f5;
  border-radius: var(--r-sm);
  color: #3730a3;
  cursor: pointer;
  font-size: var(--fs-xs);
}

.hint-vars code:hover {
  background: #e0e7ff;
}

.cchip {
  margin-left: 8px;
  font-size: var(--fs-sm);
  font-weight: 500;
  color: #1d4ed8;
  background: #eef4ff;
  border: 1px solid #cddffb;
  border-radius: var(--r-sm);
  padding: 2px var(--sp-2);
  vertical-align: middle;
}

.editor {
  display: grid;
  grid-template-columns: 320px minmax(0, 1fr);
  gap: 12px;
  align-items: start;
}

@media (max-width: 1080px) {
  .editor {
    /*
     * 必须写 minmax(0, 1fr)，不能只写 1fr。
     *
     * grid 里 1fr 的隐式 min-width 是 auto —— 意思是「不小于内容的 min-content」。
     * 卡片里那个 .ellip（width:100%）把 min-content 撑到几十个字宽，
     * 于是这一列被顶到 530px，右边直接被裁掉。
     * minmax(0, ...) 才允许它缩到比内容还窄（内容自己省略号 / 换行）。
     */
    grid-template-columns: minmax(0, 1fr);
  }
}

/*
 * 左右原先是 var(--sp-3)（12），比全站卡片的 16 少 4 ——
 * 同一列上下两张卡（「考核项」和「变更日志」）内容左边界差 4px，
 * 一页里自己就对不齐。跟 .card 统一成 12/16。
 */
.list,
.detail {
  padding: var(--sp-3) var(--sp-4);
}

.items {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.items li {
  padding: var(--sp-2) var(--sp-2);
  border: 1px solid var(--line-soft);
  border-radius: var(--r-md);
  cursor: pointer;
  background: var(--card);
}

.items li:hover {
  background: #f6f8fd;
}

.items li.on {
  border-color: #93b4f7;
  background: #eef4ff;
}

.itop {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
}

.itop b {
  font-size: var(--fs-md);
  min-width: 0;
}

.isub {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-top: 2px;
}

.mini-btn {
  border: 1px solid var(--line);
  background: var(--card);
  border-radius: var(--r-sm);
  padding: 0 var(--sp-1);
  font-size: var(--fs-sm);
  line-height: 18px;
  color: #4a525a;
  cursor: pointer;
}

.mini-btn:hover {
  background: #eef1f5;
}

.mini-btn.danger {
  color: #b91c1c;
}

.mini-btn:disabled {
  opacity: 0.4;
  cursor: default;
}

.addrow {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
}

.mini.off {
  color: var(--err);
}

.globals {
  display: flex;
  flex-wrap: wrap;
  gap: var(--sp-2);
  margin-top: 12px;
  padding: var(--sp-2);
  border-top: 1px solid var(--line-soft);
}

/*
 * 两列字段网格。
 *
 * 间距分两档，这是「分组感」的来源（原来行列都是 8px，两组字段之间和组内一样宽，
 * 眼睛看不出「名称/简称」和「满分/采集方式」是两件事）：
 *   组内  行 12 / 列 16  —— 同一批字段互相贴近
 *   组间  24            —— 换一组字段，明显断开
 */
.grid2 {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: var(--sp-3) var(--sp-4);
}
.grid2 + .grid2,
.grid2 + h4,
h4 + .grid2 {
  margin-top: var(--sp-5);
}

/*
 * 窄字段（数字、分值、日期）：输入框按内容收紧，不撑满整格。
 * 「满分」是个两位数，占 400px 一整行的话，宽度就不携带任何信息了。
 *
 * 规则参数区（起始分、每次扣几分、几次归零）也一样 —— 那里全是数字，
 * 原来每个都横跨一整行，一屏只能看到四五行，扫读很累。
 */
.field-sm .input,
.field-sm .select,
.params .pf .input,
.params .pf .select {
  max-width: var(--w-field-sm);
}

.detail h4 {
  margin: 16px 0 8px;
  font-size: var(--fs-md);
  color: #374151;
  padding: var(--sp-2);
  border-top: 1px dashed var(--line-soft);
}

.field {
  display: flex;
  flex-direction: column;
  gap: var(--sp-1);
}

.field > span {
  font-size: var(--fs-sm);
  color: #4a525a;
}

.field.inline {
  flex-direction: row;
  align-items: center;
  gap: var(--sp-2);
}

.params {
  display: flex;
  flex-direction: column;
  gap: var(--sp-2);
  margin: var(--sp-2);
}

.subfields {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.tbl {
  display: flex;
  flex-direction: column;
  gap: var(--sp-1);
}

.trow {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
}

.rulehint {
  margin: var(--sp-4) 0 0;
  line-height: 1.6;
}

.check {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  font-size: var(--fs-md);
  color: #475569;
  margin: var(--sp-2);
}

.adv {
  margin: var(--sp-3);
}

.adv summary {
  cursor: pointer;
  font-size: var(--fs-sm);
  color: #64748b;
}

.adv textarea {
  margin: var(--sp-2);
  font-family: Consolas, monospace;
  font-size: var(--fs-sm);
}

/* 右栏里撑满卡片剩余高度自己滚（卡片由 .ws-right > * 撑满整栏） */
.log {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: var(--sp-2);
  flex: 1;
  min-height: 0;
  overflow: auto;
}

.log li {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 8px;
  font-size: var(--fs-sm);
  padding: var(--sp-1) 0;
  border-top: 1px solid var(--line-soft);
}

.log li:first-child {
  border-top: none;
}

.log .when {
  color: var(--dim);
  font-variant-numeric: tabular-nums;
}

.log .note {
  color: #7a5a20;
  background: #fbf7ef;
  border-radius: var(--r-sm);
  padding: 0 var(--sp-1);
}

.cmp {
  display: flex;
  align-items: center;
  gap: var(--sp-4);
  padding: var(--sp-3) 4px;
}

.cmpcol {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.cmpcol b {
  font-size: 24px;
  font-variant-numeric: tabular-nums;
}

.cmpcol.after b {
  color: var(--ok);
}

.arrow {
  color: var(--dim);
  font-size: 18px;
}

.row {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
}

.spacer {
  flex: 1;
}

.ellip {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
  min-width: 0;
}

.mono {
  font-family: Consolas, monospace;
}

.ok {
  color: var(--ok);
}

.bad {
  color: var(--err);
}

.hint ul {
  margin: 4px 0 0;
  padding: var(--sp-4);
}
</style>
