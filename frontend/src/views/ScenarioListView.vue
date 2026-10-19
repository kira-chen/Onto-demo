<script setup>
/**
 * 场景包列表。一个场景包 = 一整套打包好的业务场景：有哪些源系统、每个系统里有什么数据、
 * 要建哪些业务对象、怎么同步。「查看 / 编辑」进入它的源数据页；「装入」把它配进系统；
 * 「清空」把它装进来的业务对象、同步数据、叫法和处理记录全部删掉（场景包本身保留，可再装）。
 */
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import * as api from '../api'
import { useMetaStore } from '../stores/meta'
import { syncNowAfterImport } from '../local/scheduler'

const router = useRouter()
const meta = useMetaStore()

const scenarios = ref([])
const loading = ref(false)
const importingCode = ref('')

const clearingCode = ref('')

onMounted(load)

async function load() {
  loading.value = true
  try {
    scenarios.value = await api.listScenarios()
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    loading.value = false
  }
}

function open(row) {
  router.push(`/scenarios/${row.code}`)
}

async function doImport(row) {
  importingCode.value = row.code
  try {
    const res = await api.importScenario(row.code)
    // 装入后立即首次同步，不用等定时那一轮，也不用逐个点
    const sync = syncNowAfterImport()
    ElMessage.success(
      `已装入「${row.name}」：${res.object_types.length} 类业务对象、${res.sync_tasks} 个同步任务` +
        (sync ? `；已自动同步一次，写入 ${sync.stats.upserted} 条数据` : '')
    )
    await Promise.all([load(), meta.loadAll()])
    meta.bump()
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    importingCode.value = ''
  }
}

async function doClear(row) {
  try {
    await ElMessageBox.confirm(
      `会删掉「${row.name}」装进来的全部内容：业务对象、同步来的数据、叫法对照、待确认与处理记录。场景包本身和它的源数据保留，可以再次装入。别的场景包不受影响。这一步没法撤销。`,
      '清空这个场景',
      { type: 'warning', confirmButtonText: '确定清空', cancelButtonText: '先不了' }
    )
  } catch {
    return
  }
  clearingCode.value = row.code
  try {
    await api.uninstallScenario(row.code)
    ElMessage.success(`已清空「${row.name}」`)
    await Promise.all([load(), meta.loadAll()])
    meta.bump()
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    clearingCode.value = ''
  }
}
</script>

<template>
  <div class="scenario-list">
    <div class="intro">
      <p>
        一个「场景包」就是一整套打包好的业务场景：有哪些业务系统、每个系统里有什么数据、要建哪些业务对象、数据怎么同步过来，全都写在一份
        JSON 里。系统本身不含任何业务知识，换场景就是换场景包。
      </p>
    </div>

    <el-table v-loading="loading" :data="scenarios" row-key="code" @row-dblclick="open">
      <el-table-column label="场景包" min-width="200">
        <template #default="{ row }">
          <a href="#" class="name" @click.prevent="open(row)">{{ row.name }}</a>
          <div class="code">{{ row.code }}</div>
        </template>
      </el-table-column>
      <el-table-column prop="description" label="里面有什么" min-width="320">
        <template #default="{ row }"><div class="desc">{{ row.description }}</div></template>
      </el-table-column>
      <el-table-column label="源数据" width="190">
        <template #default="{ row }">
          <div>{{ row.source_systems }} 个系统 · {{ row.collections ?? '—' }} 张表</div>
          <div class="sub">{{ row.records ?? '—' }} 条记录</div>
        </template>
      </el-table-column>
      <el-table-column label="业务对象" width="100">
        <template #default="{ row }">{{ row.object_types }} 类</template>
      </el-table-column>
      <el-table-column label="状态" width="170">
        <template #default="{ row }">
          <div class="tags">
            <el-tag v-if="row.imported" size="small">已装入</el-tag>
            <el-tag v-if="row.edited" size="small" type="warning">数据改过</el-tag>
          </div>
        </template>
      </el-table-column>
      <el-table-column label="操作" width="190" fixed="right">
        <template #default="{ row }">
          <el-button size="small" @click="open(row)">查看 / 编辑</el-button>
          <el-button
            v-if="!row.imported"
            size="small"
            type="primary"
            :loading="importingCode === row.code"
            @click="doImport(row)"
          >装入</el-button>
          <el-button
            v-else
            size="small"
            type="danger"
            plain
            :loading="clearingCode === row.code"
            @click="doClear(row)"
          >清空</el-button>
        </template>
      </el-table-column>
    </el-table>

    <p class="foot">
      装入之后：数据会自动接入一次（<router-link to="/sync">数据接入</router-link>）→
      <router-link to="/identity">身份合并</router-link>处理系统拿不准的 →
      <router-link to="/objects">对象查询</router-link>看结果，或直接到<router-link to="/playground">AI 问答</router-link>提问。
      想重新装同一个场景，先点它这一行的「清空」。
    </p>
  </div>
</template>

<style scoped>
.scenario-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}
.intro {
  display: flex;
  align-items: flex-start;
  gap: var(--space-5);
}
.intro p {
  flex: 1;
  margin: 0;
  max-width: 78ch;
  font-size: var(--fs-sm);
  line-height: var(--lh-base);
  color: var(--c-text-muted);
}
.name {
  font-weight: var(--fw-medium);
  color: var(--c-text-strong);
  text-decoration: none;
}
.name:hover {
  color: var(--c-accent);
}
.code {
  font-family: var(--font-mono);
  font-size: var(--fs-xs);
  color: var(--c-text-faint);
}
.desc {
  font-size: var(--fs-sm);
  line-height: var(--lh-base);
  color: var(--c-text-muted);
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.sub {
  font-size: var(--fs-xs);
  color: var(--c-text-faint);
}
.tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.foot {
  margin: 0;
  font-size: var(--fs-sm);
  line-height: var(--lh-base);
  color: var(--c-text-muted);
}
code {
  font-family: var(--font-mono);
  font-size: var(--fs-xs);
}
</style>
