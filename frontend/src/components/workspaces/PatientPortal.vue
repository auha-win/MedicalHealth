<script lang="ts">
import { defineComponent } from "vue";
import { usePatientPortal } from "./patientPortal/usePatientPortal";
import PatientPortalOverview from "./patientPortal/PatientPortalOverview.vue";
import PatientPortalTriageTab from "./patientPortal/PatientPortalTriageTab.vue";
import PatientPortalRegisterTab from "./patientPortal/PatientPortalRegisterTab.vue";
import PatientPortalQueueTab from "./patientPortal/PatientPortalQueueTab.vue";
import PatientPortalBillingTab from "./patientPortal/PatientPortalBillingTab.vue";
import PatientPortalCareTab from "./patientPortal/PatientPortalCareTab.vue";
import PatientPortalRecordTab from "./patientPortal/PatientPortalRecordTab.vue";
import PatientPortalOverlays from "./patientPortal/PatientPortalOverlays.vue";

export default defineComponent({
  name: "PatientPortal",
  components: {
    PatientPortalOverview,
    PatientPortalTriageTab,
    PatientPortalRegisterTab,
    PatientPortalQueueTab,
    PatientPortalBillingTab,
    PatientPortalCareTab,
    PatientPortalRecordTab,
    PatientPortalOverlays
  },
  setup() {
    const portal = usePatientPortal();
    return { ...portal, portalContext: portal };
  }
});
</script>

<template>
  <section class="patient-portal patient-portal-root">
    <div class="phone-shell surface">
      <!-- 首页概览：就诊卡 / 待办 / 进度 / 金刚区 / 3D 导航入口 -->
      <PatientPortalOverview v-if="tabGroup === 'home'" :portal-context="portalContext" />

      <!-- 业务分组：就诊 / 记录 -->
      <div v-else class="business-view">
        <div ref="tabsAnchorRef" class="patient-tabs-anchor">
          <el-tabs v-model="activeTab" stretch class="patient-tabs">
            <el-tab-pane label="问诊" name="triage">
              <PatientPortalTriageTab :portal-context="portalContext" />
            </el-tab-pane>
            <el-tab-pane label="挂号" name="register">
              <PatientPortalRegisterTab :portal-context="portalContext" />
            </el-tab-pane>
            <el-tab-pane label="候诊" name="queue">
              <PatientPortalQueueTab :portal-context="portalContext" />
            </el-tab-pane>
            <el-tab-pane label="缴费" name="billing">
              <PatientPortalBillingTab :portal-context="portalContext" />
            </el-tab-pane>
            <el-tab-pane label="诊疗" name="medicine">
              <PatientPortalCareTab :portal-context="portalContext" />
            </el-tab-pane>
            <el-tab-pane label="病历" name="record">
              <PatientPortalRecordTab :portal-context="portalContext" />
            </el-tab-pane>
          </el-tabs>
        </div>
      </div>
    </div>

    <PatientPortalOverlays :portal-context="portalContext" />
  </section>
</template>

<style src="./patientPortal/PatientPortal.css"></style>
<style src="./patientPortal/PatientPortal.overlays.css"></style>
