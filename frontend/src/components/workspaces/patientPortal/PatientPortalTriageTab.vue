<script lang="ts">
import TriageAgentPanel from "../../ai/TriageAgentPanel.vue";
import { defineComponent, type PropType } from "vue";
import type { PatientPortalContext } from "./usePatientPortal";
export default defineComponent({
    name: "PatientPortalTriageTab",
    components: { TriageAgentPanel },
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
            <TriageAgentPanel
              :token="workflow.patientToken || auth.token"
              @registered="handleAgentRegistered"
              @triage-updated="handleAgentTriageUpdated"
              @triage-reset="handleAgentTriageReset"
            />
            <!-- 传统表单默认折叠，AI 问诊为主入口，减少首屏认知负担 -->
            <button
              type="button"
              class="legacy-triage-toggle"
              :aria-expanded="showLegacyTriageForm"
              @click="showLegacyTriageForm = !showLegacyTriageForm"
            >
              <span>
                <strong>传统表单分诊（兼容入口）</strong>
                <small>如需手动填写完整表单，点此展开</small>
              </span>
              <span class="legacy-triage-arrow" :class="{ 'is-open': showLegacyTriageForm }" aria-hidden="true">›</span>
            </button>
            <template v-if="showLegacyTriageForm">
              <div class="triage-form-card">
                <el-form label-position="top">
                  <el-form-item label="主诉">
                    <el-input v-model="triageForm.chiefComplaint" placeholder="一句话概括主要不适" />
                  </el-form-item>
                  <el-form-item label="症状描述">
                    <el-input v-model="triageForm.symptomDescription" type="textarea" :rows="3" placeholder="起病时间、症状变化、伴随情况" />
                  </el-form-item>
                  <el-form-item label="既往史">
                    <el-input v-model="triageForm.medicalHistory" placeholder="过敏史、慢性病、手术史" />
                  </el-form-item>
                  <el-form-item label="就诊诉求">
                    <el-input v-model="triageForm.visitPurpose" placeholder="希望得到的诊疗帮助" />
                  </el-form-item>
                </el-form>
              </div>

              <div class="action-row triage-action-dock">
                <el-button type="primary" :loading="patientAction === 'triage' || workflow.busy" :disabled="Boolean(patientAction) || workflow.busy" @click="runTriage">开始分诊</el-button>
              </div>
            </template>

            <div v-if="hasTriageRecommendation" class="result-card">
              <div class="result-head">
                <div class="result-head-title">
                  <span class="result-badge">AI 分诊建议</span>
                  <strong>{{ triageDepartmentName }}</strong>
                </div>
                <div class="result-head-tags">
                  <span v-if="workflow.triage?.urgency" class="status-pill status-pill-warning">紧急程度 {{ formatUrgency(workflow.triage.urgency) }}</span>
                  <span v-if="triageStatusText" class="status-pill status-pill-success">{{ triageStatusText }}</span>
                  <el-button
                    v-if="triageDepartmentName"
                    size="small"
                    type="primary"
                    plain
                    @click="openNavigation({ departmentName: triageDepartmentName })"
                  >
                    3D 导航
                  </el-button>
                </div>
              </div>
              <p class="result-reason">{{ triageReasonText }}</p>
              <div class="result-meta">
                <p class="muted">以上为 AI 辅助分诊建议，需由医生最终确认。</p>
                <p v-if="recommendedDoctorsText" class="muted">推荐医生：{{ recommendedDoctorsText }}</p>
              </div>
              <div v-if="recommendedDoctors.length" class="doctor-list">
                <button v-for="doctor in recommendedDoctors" :key="doctor.doctorProfileId" type="button" @click="loadSchedules(Number(doctor.doctorProfileId))">
                  <span class="doctor-profile">
                    <span class="doctor-avatar">{{ (doctor.doctorName || "医").charAt(0) }}</span>
                    <span>
                      <span class="doctor-name">{{ doctor.doctorName }}</span>
                      <span class="doctor-title">{{ doctor.title || "医生" }}</span>
                    </span>
                  </span>
                  <span class="doctor-action">选择挂号 →</span>
                </button>
              </div>
            </div>
            <el-alert
              v-if="workflow.triageFallbackNotice"
              class="triage-alert"
              type="warning"
              :closable="false"
              :title="workflow.triageFallbackNotice"
            />
          </div>
</template>
