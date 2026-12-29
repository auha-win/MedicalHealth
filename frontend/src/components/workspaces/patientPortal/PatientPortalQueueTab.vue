<script lang="ts">

import { defineComponent, type PropType } from "vue";
import type { PatientPortalContext } from "./usePatientPortal";
export default defineComponent({
    name: "PatientPortalQueueTab",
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
            <div class="tab-section-head">
              <h3>我的挂号与候诊</h3>
              <span class="tab-section-sub">查看挂号状态与候诊叫号</span>
            </div>
            <template v-if="workflow.registrations.length">
              <div class="record-list">
                <article v-for="item in workflow.registrations" :key="item.id" class="reg-card">
                  <div class="reg-card-head">
                    <strong>{{ item.departmentName }} · {{ item.doctorName }}</strong>
                    <span class="reg-date">{{ item.appointmentDate }} {{ formatTimeSlot(item.timeSlot) }}</span>
                  </div>
                  <div class="record-tags">
                    <el-tag :type="String(item.status || '').toUpperCase() === 'CANCELLED' ? 'info' : 'primary'">{{ registrationStatusText(item) }}</el-tag>
                    <el-tag v-if="formatPaymentStatus(item.paymentStatus) !== registrationStatusText(item)" :type="item.paymentStatus === 'PAID' ? 'success' : item.paymentStatus === 'CANCELLED' ? 'info' : 'warning'">{{ formatPaymentStatus(item.paymentStatus) }}</el-tag>
                    <el-tag v-if="item.compensationStatus === 'PENDING'" type="warning">需刷新确认</el-tag>
                    <el-tag v-if="item.queueTicketId" type="success">候诊序号 {{ item.queueTicketId }}</el-tag>
                    <el-button
                      v-if="!TERMINAL_REGISTRATION_STATUSES.has(String(item.status || '').toUpperCase())"
                      size="small"
                      type="primary"
                      plain
                      @click="openRegistrationNavigation(item)"
                    >
                      {{ registrationNavigationLabel(item) }}
                    </el-button>
                    <el-button
                      v-if="canCancelRegistration(item)"
                      size="small"
                      type="danger"
                      plain
                      :loading="patientAction === `cancel-registration-${item.id}`"
                      :disabled="Boolean(patientAction) || workflow.busy"
                      @click="cancelRegistration(item)"
                    >
                      取消挂号
                    </el-button>
                    <el-button
                      v-else-if="canRequestPaidRegistrationRefund(item)"
                      size="small"
                      type="warning"
                      plain
                      :disabled="Boolean(patientAction) || workflow.busy"
                      @click="cancelRegistration(item)"
                    >
                      退号退费
                    </el-button>
                  </div>
                </article>
              </div>
              <div class="next-step-card">
                <div class="next-step-head">
                  <div class="next-step-label">{{ nextStepTitle }}</div>
                  <el-button size="small" type="primary" plain @click="openNavigation()">3D 导航前往</el-button>
                </div>
                <div class="next-step-desc">{{ nextStepDescription }}</div>
              </div>
            </template>
            <el-empty v-else description="暂无挂号记录">
              <el-button type="primary" @click="handlePortalAction('register')">去挂号</el-button>
            </el-empty>
          </div>
</template>
