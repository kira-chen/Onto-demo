<script setup>
import { onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import * as api from '../api'
import { useMetaStore } from '../stores/meta'
import { relativeTime, cellText } from '../utils/format'

const meta = useMetaStore()
const systems = ref([])
const loading = ref(false)

// 查看数据抽屉
const drawerVisible = ref(false)
const drawerSystem = ref(null)
const collections = ref([])
const collectionsLoading = ref(false)

// 新增对话框
const createVisible = ref(false)
const creating = ref(false)
const createFormRef = ref()
const createForm = reactive({ code: '', name: '', baseUrl: '' })
const createRules = {
  code: [{ required: true, message: '请输入编码，如 crm', trigger: 'blur' }],
  name: [{ required: true, message: '请输入显示名', trigger: 'blur' }],
  baseUrl: [{ required: true, message: '请输入基础地址，如 /mock/crm', trigger: 'blur' }],
}

onMounted(load)

async function load() {
  loading.value = true
  try {
    systems.value = await api.listSourceSystems()
    meta.sourceSystems = systems.value
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    loading.value = false
  }
}

async function probe(row) {
  row._probing = true
  try {
    const res = await api.probeSourceSystem(row.id)
    if (res.ok) {
      ElMessage.success(`连通正常，延迟 ${res.latency_ms}ms${res.detail ? '：' + res.detail : ''}`)
    } else {
      ElMessage.warning(`连通失败${res.detail ? '：' + res.detail : ''}`)
    }
    await load()
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    row._probing = false
  }
}

/** el-switch before-change：停用前确认（演示点：会导致虚拟属性降级） */
function beforeToggle(row) {
  return async () => {
    if (row.status === 'ACTIVE') {
      try {
        await ElMessageBox.confirm(
          `停用「${row.name}」后，依赖该源的虚拟属性将降级为「最后成功值」，物化同步也会失败（这是演示降级的入口）。确认停用？`,
          '停用源系统',
          { type: 'warning', confirmButtonText: '确认停用', cancelButtonText: '取消' }
        )
      } catch {
        return false
      }
    }
    const next = row.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE'
    try {
      await api.updateSourceSystem(row.id, { status: next })
      ElMessage.success(next === 'ACTIVE' ? '已启用' : '已停用')
      await load()
      return true
    } catch (e) {
      return false
    }
  }
}

async function openDrawer(row) {
  drawerSystem.value = row
  drawerVisible.value = true
  collections.value = []
  collectionsLoading.value = true
  try {
    collections.value = await api.listCollections(row.id)
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    collectionsLoading.value = false
  }
}

async function submitCreate() {
  await createFormRef.value.validate()
  creating.value = true
  try {
    await api.createSourceSystem({ ...createForm })
    ElMessage.success('源系统已注册')
    createVisible.value = false
    createForm.code = ''
    createForm.name = ''
    createForm.baseUrl = ''
    await load()
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    creating.value = false
  }
}
</script>

<template>
  <div>
    <el-card shadow="never">
      <template #header>
        <div class="card-head">
          <span>已注册源系统</span>
          <el-button type="primary" @click="createVisible = true">注册源系统</el-button>
        </div>
      </template>
      <el-table v-loading="loading" :data="systems" stripe>
        <el-table-column prop="code" label="编码" width="90">
          <template #default="{ row }">
            <el-tag size="small" type="info">{{ row.code }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="name" label="名称" min-width="140" />
        <el-table-column prop="baseUrl" label="基础地址" min-width="140" />
        <el-table-column label="状态" width="90">
          <template #default="{ row }">
            <el-tag size="small" :type="row.status === 'ACTIVE' ? 'success' : 'danger'">
              {{ row.status === 'ACTIVE' ? '启用中' : '已停用' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="连通探测" min-width="160">
          <template #default="{ row }">
            <template v-if="row.lastProbeAt">
              <el-tag size="small" :type="row.probeOk ? 'success' : 'danger'" effect="plain">
                {{ row.probeOk ? '连通' : '失败' }}
              </el-tag>
              <span class="probe-time">{{ relativeTime(row.lastProbeAt) }}</span>
            </template>
            <span v-else class="probe-time">未探测</span>
          </template>
        </el-table-column>
        <el-table-column label="启停" width="90">
          <template #default="{ row }">
            <el-switch :model-value="row.status === 'ACTIVE'" :before-change="beforeToggle(row)" />
          </template>
        </el-table-column>
        <el-table-column label="操作" width="200" fixed="right">
          <template #default="{ row }">
            <el-button size="small" :loading="row._probing" @click="probe(row)">测试连通</el-button>
            <el-button size="small" type="primary" plain @click="openDrawer(row)">查看数据</el-button>
          </template>
        </el-table-column>
      </el-table>
    </el-card>

    <!-- 查看数据抽屉 -->
    <el-drawer v-model="drawerVisible" :title="`源数据预览 — ${drawerSystem?.name || ''}`" size="60%">
      <div v-loading="collectionsLoading">
        <el-empty v-if="!collectionsLoading && !collections.length" description="该源暂无可预览的数据集" />
        <div v-for="col in collections" :key="col.name" class="collection-block">
          <div class="collection-head">
            <span class="collection-name">{{ col.name }}</span>
            <el-tag size="small" type="warning" effect="plain">主键字段：{{ col.key_field }}</el-tag>
            <el-tag size="small" type="info" effect="plain">共 {{ col.total }} 条</el-tag>
          </div>
          <div class="collection-fields">
            <span class="fields-label">字段：</span>
            <el-tag v-for="f in col.fields" :key="f" size="small" class="field-tag">{{ f }}</el-tag>
          </div>
          <el-table :data="col.sample || []" size="small" border max-height="260">
            <el-table-column
              v-for="f in col.fields"
              :key="f"
              :label="f"
              min-width="110"
              show-overflow-tooltip
            >
              <template #default="{ row }">{{ cellText(row[f]) }}</template>
            </el-table-column>
          </el-table>
        </div>
      </div>
    </el-drawer>

    <!-- 新增源系统对话框 -->
    <el-dialog v-model="createVisible" title="注册源系统" width="480px">
      <el-form ref="createFormRef" :model="createForm" :rules="createRules" label-width="90px">
        <el-form-item label="编码" prop="code">
          <el-input v-model="createForm.code" placeholder="如 crm / erp / oms / wms" />
        </el-form-item>
        <el-form-item label="名称" prop="name">
          <el-input v-model="createForm.name" placeholder="如 销售易CRM" />
        </el-form-item>
        <el-form-item label="基础地址" prop="baseUrl">
          <el-input v-model="createForm.baseUrl" placeholder="如 /mock/crm" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="createVisible = false">取消</el-button>
        <el-button type="primary" :loading="creating" @click="submitCreate">注册</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.probe-time {
  margin-left: 8px;
  color: #909399;
  font-size: 12px;
}
.collection-block {
  margin-bottom: 24px;
}
.collection-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}
.collection-name {
  font-weight: 600;
  font-size: 15px;
}
.collection-fields {
  margin-bottom: 8px;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
.fields-label {
  color: #909399;
  font-size: 12px;
}
.field-tag {
  font-family: monospace;
}
</style>
