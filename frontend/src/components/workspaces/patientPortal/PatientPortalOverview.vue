<script lang="ts">
import { CircleCheck, Location, Tickets } from "@element-plus/icons-vue";
import { defineComponent, type PropType } from "vue";
import type { PatientPortalContext } from "./usePatientPortal";
export default defineComponent({
    name: "PatientPortalOverview",
    components: { CircleCheck, Location, Tickets },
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
      <div class="home-view">
        <div class="patient-card">
          <div class="patient-card-glow" aria-hidden="true"></div>
          <div class="patient-pass-top">
            <div>
              <span class="pass-label">智慧云医院电子就诊卡</span>
              <strong>{{ workflow.patient.realName || "现场患者" }}</strong>
            </div>
            <el-button :icon="Refresh" circle :loading="refreshing" @click="refreshAll" />
          </div>
          <div class="patient-pass-meta">
            <div class="patient-card-item">
              <span class="muted">病历号</span>
              <strong>{{ workflow.patient.recordNo || workflow.patient.patientId || "未建档" }}</strong>
            </div>
            <div class="patient-card-item">
              <span class="muted">手机号</span>
              <strong>{{ workflow.patient.phone }}</strong>
            </div>
          </div>
          <button type="button" class="visit-code-trigger" @click="showVisitCode = true">
            <span class="visit-code-trigger-copy">
              <strong>电子就诊码</strong>
              <small>{{ visitDisplayCode || "未建档" }} · 点击放大</small>
            </span>
            <img v-if="visitCodeUrl" class="visit-code-qr-mini" :src="visitCodeUrl" alt="电子就诊码" width="60" height="60" />
            <el-icon v-else><Tickets /></el-icon>
          </button>
        </div>

        <!-- 待办提醒：把需要患者处理的事项前置，点击直达对应页签 -->
        <div v-if="todoItems.length" class="todo-strip" role="region" aria-label="待办事项">
          <div class="todo-strip-head">
            <span class="todo-strip-title">待办事项</span>
            <span class="todo-strip-count">{{ todoItems.length }} 项</span>
          </div>
          <div class="todo-list">
            <button
              v-for="item in todoItems"
              :key="item.key"
              type="button"
              class="todo-item"
              :class="`is-${item.tone}`"
              @click="handlePortalAction(item.tab)"
            >
              <span class="todo-dot" aria-hidden="true"></span>
              <span class="todo-label">{{ item.label }}</span>
              <span class="todo-arrow" aria-hidden="true">去处理 ›</span>
            </button>
          </div>
        </div>

        <!-- 就诊进度条：挂号 → 接诊 → 医技 → 药房 → 离院 -->
        <div v-if="journeyHasProgress" class="journey-progress" role="region" aria-label="就诊进度">
          <div class="journey-progress-head">
            <span class="journey-progress-title">就诊进度</span>
            <span class="journey-progress-badge">{{ navJourney.stageBadge }}</span>
          </div>
          <ol class="journey-steps">
            <li
              v-for="stage in journeyStages"
              :key="stage.key"
              class="journey-step"
              :class="`is-${stage.status}`"
              :aria-current="stage.status === 'active' ? 'step' : undefined"
            >
              <span class="journey-node" aria-hidden="true">
                <el-icon v-if="stage.status === 'done'"><CircleCheck /></el-icon>
              </span>
              <span class="journey-label">{{ stage.label }}</span>
            </li>
          </ol>
          <p class="journey-headline">{{ navJourney.stageHeadline }}</p>
        </div>

        <!-- 金刚区：4 大高频入口按优先级不等面积，3 个次要入口次之 -->
        <div class="action-grid" aria-label="患者门户高频入口">
          <button
            v-for="(item, index) in primaryActions"
            :key="item.key"
            type="button"
            :class="[
              { active: activeTab === item.key, done: item.done, 'is-featured': index === 0 },
              `is-${item.key}`
            ]"
            @click="handlePortalAction(item.key)"
          >
            <span class="action-icon"><el-icon><component :is="item.done ? CircleCheck : item.icon" /></el-icon></span>
            <span class="action-copy">
              <strong>{{ item.label }}</strong>
              <small>{{ item.caption }}</small>
            </span>
          </button>
        </div>
        <div class="secondary-actions" aria-label="患者门户更多入口">
          <button
            v-for="item in secondaryActions"
            :key="item.key"
            type="button"
            :class="{ active: activeTab === item.key, done: item.done }"
            @click="handlePortalAction(item.key)"
          >
            <el-icon><component :is="item.done ? CircleCheck : item.icon" /></el-icon>
            <span>{{ item.label }}</span>
          </button>
        </div>

        <!-- Auto-activated Indoor 3D Navigation Strip (native to PatientPortal) -->
        <button type="button" class="nav-entry-card" @click="openNavigation()">
          <div class="nav-entry-left">
            <div class="nav-entry-badge">
              <span class="nav-pulse"></span>
              <span>{{ journeyHasProgress ? "室内导航" : navJourney.stageBadge }}</span>
            </div>
            <strong class="nav-entry-dest">下一站：{{ navNextDestination }}</strong>
            <small class="nav-entry-sub">{{ navNextAction }}</small>
          </div>
          <span class="nav-entry-cta">
            <el-icon><Location /></el-icon>
            <span>3D 指路</span>
          </span>
        </button>
      </div>
</template>
