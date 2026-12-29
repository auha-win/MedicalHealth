<script lang="ts">
import { Bell } from "@element-plus/icons-vue";
import { defineComponent, type PropType } from "vue";
import type { PatientPortalContext } from "./usePatientPortal";
export default defineComponent({
    name: "PatientPortalRecordTab",
    components: { Bell },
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
              <h3>电子病历与通知</h3>
              <span class="tab-section-sub">正式病历、就诊记录与实时消息</span>
            </div>
            <div v-if="workflow.medicalRecords.length" class="record-list">
              <article v-for="item in workflow.medicalRecords" :key="item.id" class="care-card">
                <div class="care-card-head"><span class="care-badge care-badge-record">病历</span><strong>{{ recordDisplayTitle(item) }}</strong></div>
                <span class="care-item-name">{{ item.patientName || workflow.patient.realName }}</span>
                <div class="record-tags">
                  <el-tag :type="String(item.status).toUpperCase() === 'ARCHIVED' ? 'success' : 'warning'">
                    {{ formatOrderStatus(item.status) || "已保存" }}
                  </el-tag>
                  <el-button size="small" plain @click.stop="openRecordDetail(item)">查看详情</el-button>
                </div>
              </article>
            </div>
            <el-empty v-else description="暂无电子病历">
              <el-button type="primary" plain @click="handlePortalAction('queue')">查看就诊记录</el-button>
            </el-empty>
            <div v-if="workflow.visitOverviews.length" class="record-list">
              <article v-for="item in workflow.visitOverviews" :key="`visit-${item.visitCaseId}`" class="care-card">
                <div class="care-card-head"><span class="care-badge care-badge-visit">就诊</span><strong>{{ visitDisplayTitle(item) }}</strong></div>
                <span class="care-item-name">{{ item.departmentName }} · {{ item.doctorName }}</span>
                <div class="record-tags">
                  <el-tag>{{ formatOrderStatus(item.status) || item.status }}</el-tag>
                  <el-button size="small" plain @click.stop="openVisitDetail(item)">查看详情</el-button>
                </div>
              </article>
            </div>
            <div id="patient-notifications" class="notification-head">
              <el-icon><Bell /></el-icon>
              <strong>实时通知</strong>
            </div>
            <div v-if="notifications.items.length" class="record-list">
              <article v-for="item in notifications.items" :key="item.notificationId" class="notice-card">
                <div class="notice-card-head">
                  <strong>{{ item.title || "通知" }}</strong>
                  <el-tag size="small" :type="item.status === 'UNREAD' ? 'warning' : 'info'">
                    {{ item.status === "UNREAD" ? "未读" : "已读" }}
                  </el-tag>
                </div>
                <span class="notice-content">{{ formatNotificationContent(item.content || item.status) }}</span>
              </article>
            </div>
            <el-empty v-else description="暂无通知" />
          </div>
</template>
