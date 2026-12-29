<script lang="ts">
import { Calendar } from "@element-plus/icons-vue";
import { defineComponent, type PropType } from "vue";
import type { PatientPortalContext } from "./usePatientPortal";
export default defineComponent({
    name: "PatientPortalRegisterTab",
    components: { Calendar },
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
            <!-- 挂号三步进度条：选择号源 → 确认挂号 → 完成缴费 -->
            <ol class="reg-steps" aria-label="挂号步骤">
              <li
                v-for="(step, index) in registrationSteps"
                :key="step.label"
                class="reg-step"
                :class="`is-${step.status}`"
                :aria-current="step.status === 'active' ? 'step' : undefined"
              >
                <span class="reg-step-node">{{ step.status === 'done' ? "✓" : index + 1 }}</span>
                <span class="reg-step-label">{{ step.label }}</span>
              </li>
            </ol>
            <div class="tab-section-head">
              <h3>{{ currentRegistration ? "当前挂号" : "推荐挂号" }}</h3>
              <span class="tab-section-sub">{{ currentRegistration ? "查看本次挂号医生、时间和状态" : "选择合适号源后确认线上挂号" }}</span>
            </div>
            <div class="selected-line selected-line-highlight">
              <el-icon><Calendar /></el-icon>
              <span>{{ currentRegistration ? currentRegistrationText : selectedScheduleText }}</span>
            </div>
            <div class="action-row">
              <el-button :loading="workflow.busy" :disabled="Boolean(patientAction)" @click="loadSchedules()">刷新排班</el-button>
              <el-button v-if="!currentRegistration" type="primary" :disabled="!workflow.selectedSchedule || Boolean(patientAction) || workflow.busy" :loading="patientAction === 'registration' || workflow.busy" @click="createRegistration">
                确认线上挂号
              </el-button>
            </div>
            <div class="schedule-list">
              <button
                v-for="schedule in workflow.schedules"
                :key="schedule.scheduleId"
                type="button"
                :class="{ active: workflow.selectedSchedule?.scheduleId === schedule.scheduleId }"
                @click="selectSchedule(schedule)"
              >
                <div class="schedule-row-top">
                  <strong>{{ schedule.departmentName }} · {{ schedule.doctorName }}</strong>
                  <span class="schedule-quota" :class="`is-${quotaStatus(schedule.remainingQuota).tone}`">{{ quotaStatus(schedule.remainingQuota).label }}</span>
                </div>
                <span class="schedule-date">{{ schedule.scheduleDate }} {{ formatTimeSlot(schedule.timeSlot) }}</span>
                <span v-if="schedule.recommendationReason" class="muted schedule-reason">{{ schedule.recommendationReason }}</span>
              </button>
            </div>
          </div>
</template>
