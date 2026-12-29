<script lang="ts">

import { defineComponent, type PropType } from "vue";
import type { PatientPortalContext } from "./usePatientPortal";
export default defineComponent({
    name: "PatientPortalCareTab",
    props: {
    portalContext: {
      type: Object as PropType<PatientPortalContext>,
      required: true
    }
    },
    setup(props) {
      return props.portalContext;
    }
  });
</script>

<template>
          <div class="tab-body">
            <div class="tab-section-head tab-section-head-row">
              <div>
                <h3>处方、检查检验、取药和处置</h3>
                <span class="tab-section-sub">诊疗过程中的医嘱执行状态</span>
              </div>
              <el-button v-if="hasCareTasks" size="small" type="primary" plain @click="openNavigation()">
                AI 导航排序
              </el-button>
              <el-button
                v-if="workflow.prescriptions.length"
                size="small"
                type="primary"
                plain
                @click="openNavigation({ nodeId: 'f1_pharmacy', label: '门诊药房取药' })"
              >
                导航去药房
              </el-button>
            </div>
            <!-- 按「检查检验 / 处方 / 取药 / 处置」分组折叠，默认展开第一组 -->
            <div v-if="careGroups.length" class="care-groups">
              <section
                v-for="group in careGroups"
                :key="group.key"
                class="care-group"
                :class="{ 'is-open': openCareGroup === group.key }"
              >
                <button
                  type="button"
                  class="care-group-head"
                  :aria-expanded="openCareGroup === group.key"
                  @click="openCareGroup = openCareGroup === group.key ? '' : group.key"
                >
                  <span class="care-group-title">{{ group.label }}</span>
                  <span class="care-group-count">{{ group.count }} 项</span>
                  <span class="care-group-arrow" aria-hidden="true">›</span>
                </button>
                <div v-show="openCareGroup === group.key" class="record-list care-group-body">
                  <template v-if="group.key === 'exam'">
                    <article v-for="item in workflow.examTasks" :key="`exam-${item.id}`" class="care-card">
                      <div class="care-card-head"><span class="care-badge care-badge-exam">检查</span><strong>检查项目</strong></div>
                      <span class="care-item-name">{{ item.itemName }}</span>
                      <div class="record-tags">
                        <el-tag>{{ formatOrderStatus(item.status) || item.status }}</el-tag>
                        <el-button size="small" plain @click.stop="openTaskDetail(item, '检查')">查看详情</el-button>
                        <el-button size="small" type="primary" plain @click.stop="openNavigation({ taskName: item.itemName, taskType: 'EXAM' })">3D 导航</el-button>
                      </div>
                    </article>
                    <article v-for="item in workflow.labTasks" :key="`lab-${item.id}`" class="care-card">
                      <div class="care-card-head"><span class="care-badge care-badge-lab">检验</span><strong>检验项目</strong></div>
                      <span class="care-item-name">{{ item.itemName }}</span>
                      <div class="record-tags">
                        <el-tag>{{ formatOrderStatus(item.status) || item.status }}</el-tag>
                        <el-button size="small" plain @click.stop="openTaskDetail(item, '检验')">查看详情</el-button>
                        <el-button size="small" type="primary" plain @click.stop="openNavigation({ taskName: item.itemName, taskType: 'LAB' })">3D 导航</el-button>
                      </div>
                    </article>
                  </template>
                  <template v-else-if="group.key === 'prescription'">
                    <article v-for="item in workflow.prescriptions" :key="`rx-${item.id}`" class="care-card">
                      <div class="care-card-head"><span class="care-badge care-badge-rx">处方</span><strong>处方明细</strong></div>
                      <span class="care-item-name">金额 ￥{{ Number(item.totalAmount || 0).toFixed(2) }}</span>
                      <div class="record-tags">
                        <el-tag>{{ formatOrderStatus(item.status) || item.status }}</el-tag>
                        <el-tag v-if="prescriptionPaymentText(item) !== (formatOrderStatus(item.status) || item.status)" :type="prescriptionPaymentTag(item)">{{ prescriptionPaymentText(item) }}</el-tag>
                        <el-tag v-if="item.payment?.refundStatus && item.payment.refundStatus !== 'NONE'" type="info">
                          {{ formatOrderStatus(item.payment.refundStatus) || item.payment.refundStatus }}
                        </el-tag>
                        <el-button size="small" plain @click.stop="openPrescriptionDetail(item)">查看详情</el-button>
                        <el-button
                          v-if="String(item.payment?.paymentStatus || '').toUpperCase() === 'UNPAID' || String(item.status || '').toUpperCase() === 'WAITING_PAYMENT'"
                          size="small"
                          type="warning"
                          plain
                          @click.stop="activeTab = 'billing'"
                        >
                          去缴费
                        </el-button>
                        <el-button
                          v-else
                          size="small"
                          type="primary"
                          plain
                          @click.stop="openNavigation({ nodeId: 'f1_pharmacy', label: '门诊药房取药' })"
                        >
                          导航去药房
                        </el-button>
                      </div>
                    </article>
                  </template>
                  <template v-else-if="group.key === 'dispense'">
                    <article v-for="item in workflow.dispenseOrders" :key="`drug-${item.id}`" class="care-card">
                      <div class="care-card-head"><span class="care-badge care-badge-drug">取药</span><strong>取药记录</strong></div>
                      <span class="care-item-name">药房发药状态</span>
                      <div class="record-tags">
                        <el-tag :type="dispenseTagType(item)">{{ formatDispenseStatus(item.status) || item.status }}</el-tag>
                        <el-tag v-if="item.returnStatus && item.returnStatus !== 'NONE'" :type="dispenseTagType(item)">
                          {{ formatDispenseStatus(item.returnStatus) || item.returnStatus }}
                        </el-tag>
                        <el-button size="small" plain @click.stop="openDispenseDetail(item)">查看详情</el-button>
                        <el-button size="small" type="primary" plain @click.stop="openNavigation({ nodeId: 'f1_pharmacy', label: '门诊药房取药' })">导航去取药</el-button>
                      </div>
                    </article>
                  </template>
                  <template v-else-if="group.key === 'treatment'">
                    <article v-for="item in workflow.treatmentTasks" :key="`treatment-${item.id}`" class="care-card">
                      <div class="care-card-head"><span class="care-badge care-badge-treat">处置</span><strong>处置项目</strong></div>
                      <span class="care-item-name">{{ item.itemName }}</span>
                      <div class="record-tags">
                        <el-tag>{{ formatOrderStatus(item.status) || item.status }}</el-tag>
                        <el-button size="small" plain @click.stop="openTaskDetail(item, '处置')">查看详情</el-button>
                        <el-button size="small" type="primary" plain @click.stop="openNavigation({ taskName: item.itemName, taskType: 'TREATMENT' })">3D 导航</el-button>
                      </div>
                    </article>
                  </template>
                </div>
              </section>
            </div>
            <el-empty v-if="!careGroups.length" description="暂无处方、检查检验、处置或取药记录">
              <el-button type="primary" plain @click="handlePortalAction('register')">去挂号就诊</el-button>
            </el-empty>
          </div>
</template>
