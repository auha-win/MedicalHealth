<script lang="ts">
import { defineAsyncComponent, defineComponent, h, type PropType } from "vue";
import VisitCodeCard from "../../common/VisitCodeCard.vue";
import type { PatientPortalContext } from "./usePatientPortal";
const NavPanelLoading = defineComponent({
  name: "NavPanelLoading",
  setup() {
    return () => h("div", { class: "nav-panel-loading", role: "status" }, "正在加载院内 3D 导航…");
  }
});

const SmartNavigationPanel = defineAsyncComponent({
  loader: () => import("../../navigation/SmartNavigationPanel.vue"),
  loadingComponent: NavPanelLoading,
  delay: 150,
  timeout: 20000
});

export default defineComponent({
    name: "PatientPortalOverlays",
    components: { SmartNavigationPanel, VisitCodeCard },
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
    <Teleport to=".p-phone-screen">
      <transition name="nav-screen-slide">
        <div v-if="navState.open" class="p-nav-screen" role="dialog" aria-modal="true" aria-label="院内3D智能导航">
          <SmartNavigationPanel
            closable
            :demo-fallback="false"
            :focus-node-id="navState.focusNodeId"
            :focus-label="navState.focusLabel"
            :recommended-dept-name="workflow.triage?.recommendedDepartmentName || workflow.triage?.departmentName || workflow.triage?.department || workflow.triage?.recommendedDepartment || ''"
            @close="closeNavigation"
            @clear-focus="clearFocus"
            @navigate-tab="handleNavJumpTab"
          />
        </div>
      </transition>
    </Teleport>

    <Teleport to=".p-phone-screen">
      <transition name="phone-detail-fade">
        <div
          v-if="billDetailVisible && currentBillDetail"
          class="phone-detail-mask"
          @click.self="closeBillDetail"
        >
          <section
            class="phone-detail-panel"
            role="dialog"
            aria-modal="true"
            :aria-label="`${billTitle(currentBillDetail)}详情`"
          >
            <div class="phone-detail-grabber" aria-hidden="true"></div>
            <header class="phone-detail-header">
              <div>
                <span>费用详情</span>
                <h2>{{ billDisplayTitle(currentBillDetail) }}</h2>
              </div>
              <el-button :icon="Close" circle text aria-label="关闭费用详情" @click="closeBillDetail" />
            </header>

            <div class="phone-detail-total">
              <span>应付金额</span>
              <strong>￥{{ amount(currentBillDetail) }}</strong>
              <el-tag :type="billTagType(currentBillDetail.status)">{{ formatPaymentStatus(currentBillDetail.status) }}</el-tag>
            </div>

            <div class="phone-detail-grid">
              <div>
                <span>费用项目</span>
                <strong>{{ billTitle(currentBillDetail) }}</strong>
              </div>
              <div v-if="currentBillDetail.departmentName">
                <span>就诊科室</span>
                <strong>{{ currentBillDetail.departmentName }}</strong>
              </div>
              <div>
                <span>已支付</span>
                <strong>￥{{ Number(currentBillDetail.paidAmount || 0).toFixed(2) }}</strong>
              </div>
              <div v-if="Number(currentBillDetail.refundedAmount || 0) > 0">
                <span>已退款</span>
                <strong>￥{{ Number(currentBillDetail.refundedAmount || 0).toFixed(2) }}</strong>
              </div>
              <div v-if="currentBillDetail.createdAt">
                <span>生成时间</span>
                <strong>{{ formatDateTime(currentBillDetail.createdAt) }}</strong>
              </div>
              <div v-if="currentBillDetail.paidAt">
                <span>支付时间</span>
                <strong>{{ formatDateTime(currentBillDetail.paidAt) }}</strong>
              </div>
            </div>

            <div v-if="billInvoices(currentBillDetail.id).length" class="phone-detail-section">
              <h3>发票状态</h3>
              <p>{{ invoiceSummary(currentBillDetail) }}，可在收费窗口按需补打。</p>
            </div>

            <div class="phone-detail-section">
              <h3>状态记录</h3>
              <ol class="phone-timeline">
                <li v-for="item in patientBillTimeline(currentBillDetail)" :key="`${item.title}-${item.status || ''}`">
                  <i :class="`timeline-dot timeline-dot-${item.type || 'info'}`"></i>
                  <div>
                    <strong>{{ item.title }}</strong>
                    <span v-if="item.status">{{ item.status }}</span>
                    <p v-if="item.description">{{ item.description }}</p>
                    <small v-if="item.time">{{ formatDateTime(item.time) }}</small>
                  </div>
                </li>
              </ol>
            </div>
          </section>
        </div>
      </transition>
    </Teleport>

    <Teleport to=".p-phone-screen">
      <transition name="phone-detail-fade">
        <div
          v-if="detailVisible"
          class="phone-detail-mask"
          @click.self="closeEvidenceDetail"
        >
          <section
            class="phone-detail-panel"
            role="dialog"
            aria-modal="true"
            :aria-label="detailTitle"
          >
            <div class="phone-detail-grabber" aria-hidden="true"></div>
            <header class="phone-detail-header">
              <div>
                <span>详情</span>
                <h2>{{ detailTitle }}</h2>
              </div>
              <el-button :icon="Close" circle text aria-label="关闭详情" @click="closeEvidenceDetail" />
            </header>

            <p v-if="detailSubtitle" class="phone-detail-subtitle">{{ detailSubtitle }}</p>

            <div v-if="detailSummary.length" class="phone-detail-grid phone-detail-grid-detail">
              <div v-for="item in detailSummary" :key="item.label" :class="{ 'detail-grid-wide': item.span === 2 }">
                <span>{{ item.label }}</span>
                <strong v-if="!item.tagType">{{ stringifyDetailValue(item.value) }}</strong>
                <el-tag v-else :type="item.tagType">{{ stringifyDetailValue(item.value) }}</el-tag>
              </div>
            </div>

            <div v-if="detailTimeline.length" class="phone-detail-section">
              <h3>状态记录</h3>
              <ol class="phone-timeline">
                <li v-for="item in detailTimeline" :key="`${item.title}-${item.status || ''}-${item.time || ''}`">
                  <i :class="`timeline-dot timeline-dot-${item.type || 'info'}`"></i>
                  <div>
                    <strong>{{ item.title }}</strong>
                    <span v-if="item.status">{{ item.status }}</span>
                    <p v-if="item.description">{{ item.description }}</p>
                    <small v-if="item.time">{{ formatDateTime(item.time) || item.time }}</small>
                  </div>
                </li>
              </ol>
            </div>

            <div v-if="detailEvidence.length" class="phone-detail-section">
              <h3>操作记录</h3>
              <p v-for="item in detailEvidence" :key="item">{{ item }}</p>
            </div>

            <template v-for="section in detailSections.filter(hasSectionContent)" :key="section.title">
              <div class="phone-detail-section">
                <h3>{{ section.title }}</h3>
                <div v-if="section.items?.length" class="phone-detail-grid phone-detail-grid-detail">
                  <div v-for="item in section.items" :key="item.label" :class="{ 'detail-grid-wide': item.span === 2 }">
                    <span>{{ item.label }}</span>
                    <strong v-if="!item.tagType">{{ stringifyDetailValue(item.value) }}</strong>
                    <el-tag v-else :type="item.tagType">{{ stringifyDetailValue(item.value) }}</el-tag>
                  </div>
                </div>
                <p v-if="!isEmptyDetailValue(section.text)" class="phone-detail-text">{{ stringifyDetailValue(section.text) }}</p>
                <p v-for="record in section.records || []" :key="record" class="phone-detail-record">{{ record }}</p>
                <div v-if="section.table" class="phone-detail-table-wrap">
                  <el-table
                    :data="section.table.rows"
                    border
                    stripe
                    :empty-text="section.table.emptyText || '暂无明细'"
                    size="small"
                  >
                    <el-table-column
                      v-for="column in section.table.columns"
                      :key="column.prop"
                      :prop="column.prop"
                      :label="column.label"
                      :width="column.width"
                      show-overflow-tooltip
                    />
                  </el-table>
                </div>
              </div>
            </template>
          </section>
        </div>
      </transition>
    </Teleport>

    <!-- 电子就诊码：本地生成二维码，内容为病历号，标注演示用 -->
    <VisitCodeCard
      v-if="showVisitCode"
      :record-no="String(workflow.patient.recordNo || '')"
      :patient-id="workflow.patient.patientId"
      :name="workflow.patient.realName"
      @close="showVisitCode = false"
    />
</template>
