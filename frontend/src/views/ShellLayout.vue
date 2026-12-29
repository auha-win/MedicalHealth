<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { ElMessage, ElMessageBox } from "element-plus";
import { Bell, Fold, Hide, Search, SwitchButton, User, ArrowLeft, View } from "@element-plus/icons-vue";
import { CircleCheck, Document, FirstAidKit, Tickets, Wallet, ChatDotRound, HomeFilled, FolderOpened, UserFilled } from "@element-plus/icons-vue";
import NotificationCenter from "../components/common/NotificationCenter.vue";
import { visibleMenus } from "../config/menu";
import { useAuthStore } from "../stores/auth";
import { useNotificationStore } from "../stores/notification";
import { useWorkflowStore } from "../stores/workflow";
import { authApi } from "../api/services";
import { demoResidentIdCard, isValidResidentIdCard, normalizeResidentIdCard } from "../utils/idCard";
import { maskSensitiveValue } from "../utils/privacy";
import { cycleFontScale, FONT_SCALE_LABELS, fontScaleLevel } from "../utils/fontScale";
import { PATIENT_TAB_GROUPS, patientTabGroup, type PatientTabGroup } from "../utils/patientTab";

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const notifications = useNotificationStore();
const workflow = useWorkflowStore();
const collapsed = ref(false);
const mobileDrawerVisible = ref(false);
const menuSearch = ref("");
const showProfilePlain = ref(false);
const notificationVisible = ref(false);
const lastRouteNotice = ref("");
const isPatient = computed(() => auth.role === "PATIENT");
const profileVisible = ref(false);
const profileSaving = ref(false);
const MOBILE_PHONE_PATTERN = /^1[3-9]\d{9}$/;

const menus = computed(() => visibleMenus(auth.role, auth.permissions));
const activeNotificationToken = computed(() => workflow.patientToken || auth.token);
const grouped = computed(() => {
  const kw = menuSearch.value.trim().toLowerCase();
  const filtered = kw
    ? menus.value.filter((item) => item.title.toLowerCase().includes(kw) || item.group.toLowerCase().includes(kw))
    : menus.value;
  const map = new Map<string, typeof menus.value>();
  filtered.forEach((item) => {
    const list = map.get(item.group) || [];
    list.push(item);
    map.set(item.group, list);
  });
  return Array.from(map.entries());
});

function toggleSidebar() {
  if (typeof window !== "undefined" && window.innerWidth <= 720) {
    mobileDrawerVisible.value = !mobileDrawerVisible.value;
    return;
  }
  collapsed.value = !collapsed.value;
}

async function logout() {
  // Server-side revocation: bump tokenVersion so the 12h access token cannot be replayed.
  try {
    await authApi.logout();
  } catch {
    // Token may already be expired/invalid; local cleanup still runs.
  }
  auth.logout();
  workflow.resetPatient();
  notifications.reset();
  router.push("/login");
}

function openNotifications() {
  if (isPatient.value) {
    notificationVisible.value = false;
    router.push({
      path: "/app/patient-portal",
      query: {
        ...route.query,
        patientTab: "record",
        patientSection: "notifications",
        notificationAt: String(Date.now())
      }
    });
    return;
  }
  notificationVisible.value = true;
}

/** 适老模式：循环切换标准 / 大字 / 特大，偏好持久化到 localStorage */
function toggleFontScale() {
  const level = cycleFontScale();
  ElMessage.success(`字号已切换为「${FONT_SCALE_LABELS[level]}」`);
}

function showRouteNotice() {
  const reason = String(route.query.reason || "");
  const denied = String(route.query.denied || "");
  const key = `${reason}:${denied}`;
  if (!reason || key === lastRouteNotice.value) return;
  lastRouteNotice.value = key;
  if (reason === "forbidden") {
    ElMessage.warning("权限不足，已返回当前角色首页");
  }
}

onMounted(() => {
  notifications.loadLatest(20, activeNotificationToken.value).catch(() => undefined);
  notifications.connectWebSocket(activeNotificationToken.value);
});

watch(() => [route.query.reason, route.query.denied], showRouteNotice, { immediate: true });
watch(activeNotificationToken, (token) => {
  notifications.disconnect();
  notifications.connectWebSocket(token);
});

onBeforeUnmount(() => {
  notifications.disconnect();
});

const profileForm = reactive({
  realName: workflow.patient.realName,
  phone: workflow.patient.phone,
  gender: workflow.patient.gender,
  birthDate: workflow.patient.birthDate,
  idDocumentType: workflow.patient.idDocumentType,
  idDocumentNo: workflow.patient.idDocumentNo,
  address: workflow.patient.address
});
const profilePhoneError = computed(() => {
  const phone = profileForm.phone.trim();
  return phone && !MOBILE_PHONE_PATTERN.test(phone) ? "请输入有效的患者手机号" : "";
});
const profileIdCardError = computed(() => {
  if (profileForm.idDocumentType !== "ID_CARD") return "";
  const idDocumentNo = normalizeResidentIdCard(profileForm.idDocumentNo || "");
  return idDocumentNo && !isValidResidentIdCard(idDocumentNo) ? "请输入有效的居民身份证号" : "";
});

const patientTimeline = computed(() => [
  { label: "AI 问诊", done: Boolean(workflow.triage), icon: ChatDotRound },
  { label: "线上挂号", done: Boolean(workflow.registration || workflow.registrations.length), icon: Tickets },
  { label: "缴费", done: workflow.bills.length > 0 && workflow.bills.filter((b) => b.status === "UNPAID").length === 0, icon: Wallet },
  { label: "诊疗结果", done: Boolean(workflow.prescriptions.length || workflow.dispenseOrders.length || workflow.examTasks.length || workflow.labTasks.length || workflow.treatmentTasks.length), icon: FirstAidKit },
  { label: "病历归档", done: workflow.medicalRecords.some((item) => String(item.status).toUpperCase() === "ARCHIVED"), icon: Document }
]);

function syncProfileForm() {
  const phone = workflow.patient.phone || profileForm.phone || "13800000000";
  const idDocumentNo = normalizeResidentIdCard(workflow.patient.idDocumentNo || "");
  Object.assign(profileForm, {
    realName: workflow.patient.realName,
    phone,
    gender: workflow.patient.gender,
    birthDate: workflow.patient.birthDate,
    idDocumentType: workflow.patient.idDocumentType,
    idDocumentNo: isValidResidentIdCard(idDocumentNo) ? idDocumentNo : demoResidentIdCard(phone),
    address: workflow.patient.address
  });
}

function openProfile() {
  syncProfileForm();
  profileVisible.value = true;
}

/** 底部 TabBar 点击：首页/就诊/记录切换内容分组，我的打开个人中心覆盖层。 */
const TAB_ICONS = {
  home: HomeFilled,
  visit: Tickets,
  record: FolderOpened,
  mine: UserFilled
};

function handlePatientTab(key: PatientTabGroup | "mine") {
  if (key === "mine") {
    openProfile();
    return;
  }
  patientTabGroup.value = key;
  const scroller = document.querySelector(".p-phone-scroll");
  scroller?.scrollTo({ top: 0, behavior: "smooth" });
}

function isPatientTabActive(key: PatientTabGroup | "mine") {
  return key === "mine" ? profileVisible.value : !profileVisible.value && patientTabGroup.value === key;
}

async function saveProfile() {
  if (profileSaving.value || workflow.busy) return;
  if (profilePhoneError.value) {
    ElMessage.error("请输入有效的患者手机号");
    return;
  }
  if (profileIdCardError.value) {
    ElMessage.error(profileIdCardError.value);
    return;
  }
  profileSaving.value = true;
  try {
    await ElMessageBox.confirm("确认保存个人资料变更？保存后将同步患者档案。", "确认保存资料", {
      type: "warning",
      confirmButtonText: "确认保存",
      cancelButtonText: "取消"
    });
    await workflow.updatePatientProfile({
      ...profileForm,
      idDocumentNo: normalizeResidentIdCard(profileForm.idDocumentNo || "")
    });
    syncProfileForm();
    ElMessage.success("个人资料已保存");
  } catch (error: any) {
    if (error === "cancel") return;
    ElMessage.error(error?.message || "保存失败");
  } finally {
    profileSaving.value = false;
  }
}
</script>

<template>
  <main v-if="isPatient" class="patient-shell">
    <div class="p-phone-frame">
      <div class="p-phone-screen">
        <div class="p-dynamic-island" aria-hidden="true"></div>
        <header class="p-phone-native-header">
          <div class="p-phone-title-row">
            <span class="p-phone-eyebrow">智能门诊</span>
            <h1>{{ route.meta.title || "患者门户" }}</h1>
          </div>
          <div class="p-status-controls" aria-label="患者端快捷操作">
            <el-button
              class="font-scale-btn"
              circle
              size="small"
              :class="{ 'is-large': fontScaleLevel > 0 }"
              :title="`字号：${FONT_SCALE_LABELS[fontScaleLevel]}（点击切换）`"
              :aria-label="`字号：${FONT_SCALE_LABELS[fontScaleLevel]}，点击切换`"
              @click="toggleFontScale"
            >
              <span class="font-scale-label">字</span>
            </el-button>
            <el-button :icon="User" circle size="small" @click="openProfile" />
            <el-badge :value="notifications.unreadCount" :hidden="notifications.unreadCount === 0" :max="99">
              <el-button :icon="Bell" circle size="small" @click="openNotifications" />
            </el-badge>
            <el-button :icon="SwitchButton" circle size="small" type="danger" plain @click="logout" />
          </div>
        </header>
        <div class="p-phone-scroll">
          <div class="p-phone-content">
            <el-alert
              v-if="route.query.reason === 'forbidden'"
              class="route-alert"
              type="warning"
              :closable="false"
              show-icon
              title="权限不足，已返回当前角色首页"
              description="当前账号角色不能访问刚才的页面，请切换到有权限的账号后再操作。"
            />
            <RouterView />
          </div>
        </div>

        <nav class="p-tabbar" aria-label="患者端底部导航">
          <button
            v-for="tab in PATIENT_TAB_GROUPS"
            :key="tab.key"
            type="button"
            class="p-tabbar-item"
            :class="{ 'is-active': isPatientTabActive(tab.key) }"
            :aria-current="isPatientTabActive(tab.key) ? 'page' : undefined"
            @click="handlePatientTab(tab.key)"
          >
            <el-icon><component :is="TAB_ICONS[tab.key]" /></el-icon>
            <span>{{ tab.label }}</span>
          </button>
        </nav>

        <transition name="profile-slide">
          <div v-if="profileVisible" class="p-profile-screen">
            <header class="p-profile-navbar">
              <el-button :icon="ArrowLeft" circle size="small" @click="profileVisible = false" />
              <span class="p-profile-navbar-title">个人中心</span>
              <span class="p-profile-navbar-spacer"></span>
            </header>
            <div class="p-profile-scroll">
              <div class="p-profile-body">
                <div class="p-profile-hero">
                  <div class="p-profile-avatar">{{ (workflow.patient.realName || "患").charAt(0) }}</div>
                  <div class="p-profile-hero-text">
                    <h2>{{ workflow.patient.realName || "患者端" }}</h2>
                    <p class="muted">东软云医院 · 患者档案</p>
                  </div>
                </div>

                <div class="p-profile-info-card">
                  <div class="p-profile-info-item">
                    <span class="muted">病历号</span>
                    <strong>{{ workflow.patient.recordNo || workflow.patient.patientId || "未建档" }}</strong>
                  </div>
                  <div class="p-profile-info-item">
                    <span class="muted">手机号</span>
                    <strong>{{ showProfilePlain ? (workflow.patient.phone || "-") : maskSensitiveValue(workflow.patient.phone, "phone") }}</strong>
                  </div>
                  <div class="p-profile-info-item">
                    <span class="muted">隐私显示</span>
                    <el-button size="small" text :icon="showProfilePlain ? Hide : View" @click="showProfilePlain = !showProfilePlain">
                      {{ showProfilePlain ? "隐藏明文" : "查看明文" }}
                    </el-button>
                  </div>
                </div>

                <div class="p-profile-section-head">
                  <h3>个人档案</h3>
                  <span class="p-profile-section-sub">维护个人档案信息，保存后同步至诊疗系统</span>
                </div>
                <div class="p-profile-form-card">
                  <el-form label-position="top">
                    <el-form-item label="姓名">
                      <el-input v-model="profileForm.realName" placeholder="患者真实姓名" />
                    </el-form-item>
                    <el-form-item label="手机号" :error="profilePhoneError">
                      <el-input v-model="profileForm.phone" placeholder="用于登录与通知" />
                    </el-form-item>
                    <div class="p-profile-field-stack">
                      <el-form-item label="性别">
                        <el-radio-group v-model="profileForm.gender" class="p-profile-gender-control">
                          <el-radio-button value="MALE">男</el-radio-button>
                          <el-radio-button value="FEMALE">女</el-radio-button>
                        </el-radio-group>
                      </el-form-item>
                      <el-form-item label="出生日期" class="p-profile-date-field">
                        <el-date-picker v-model="profileForm.birthDate" value-format="YYYY-MM-DD" type="date" class="full-width" />
                      </el-form-item>
                    </div>
                    <el-form-item label="证件类型">
                      <el-select v-model="profileForm.idDocumentType" class="full-width" popper-class="clinselect-popper">
                        <el-option label="居民身份证" value="ID_CARD" />
                        <el-option label="护照（暂不开放）" value="PASSPORT" disabled />
                        <el-option label="其他证件（暂不开放）" value="OTHER" disabled />
                      </el-select>
                    </el-form-item>
                    <el-form-item label="身份证号" :error="profileIdCardError">
                      <el-input v-model="profileForm.idDocumentNo" placeholder="18位身份证号" />
                    </el-form-item>
                    <el-form-item label="地址">
                      <el-input v-model="profileForm.address" placeholder="可选" />
                    </el-form-item>
                    <el-button type="primary" :loading="profileSaving" :disabled="profileSaving || workflow.busy" @click="saveProfile">保存资料</el-button>
                  </el-form>
                </div>

                <div class="p-profile-section-head">
                  <h3>就诊闭环状态</h3>
                  <span class="p-profile-section-sub">从问诊到归档的完整流程追踪</span>
                </div>
                <div class="p-profile-timeline">
                  <div v-for="item in patientTimeline" :key="item.label" :class="{ done: item.done }">
                    <el-icon><component :is="item.done ? CircleCheck : item.icon" /></el-icon>
                    <span>{{ item.label }}</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </transition>
      </div>
    </div>
    <NotificationCenter v-model="notificationVisible" />
  </main>

  <el-container v-else class="app-shell">
    <el-aside :width="collapsed ? '72px' : '238px'" class="sidebar">
      <div class="sidebar-brand">
        <span class="logo-mark">HIS</span>
        <strong v-if="!collapsed">东软云医院</strong>
      </div>
      <div v-if="!collapsed && menus.length > 15" class="sidebar-search">
        <el-input v-model="menuSearch" size="small" clearable placeholder="搜索功能菜单..." :prefix-icon="Search" />
      </div>
      <el-scrollbar>
        <el-menu
          :default-active="String(route.name || '')"
          :collapse="collapsed"
          :unique-opened="menus.length > 15"
          router
          background-color="transparent"
          text-color="#6e6e73"
          active-text-color="#1d1d1f"
        >
          <el-sub-menu v-for="[group, items] in grouped" :key="group" :index="group">
            <template #title>
              <el-icon><component :is="items[0].icon" /></el-icon>
              <span>{{ group }}</span>
            </template>
            <el-menu-item v-for="item in items" :key="item.key" :index="item.key" :route="item.path">
              <el-icon><component :is="item.icon" /></el-icon>
              <template #title>{{ item.title }}</template>
            </el-menu-item>
          </el-sub-menu>
        </el-menu>
      </el-scrollbar>
    </el-aside>

    <el-container>
      <el-header class="topbar">
        <div class="toolbar">
          <el-button :icon="Fold" circle @click="toggleSidebar" />
          <div>
            <strong>{{ route.meta.title || "工作台" }}</strong>
            <div class="muted topbar-subtitle">当前岗位：{{ auth.roleLabel }}</div>
          </div>
        </div>
        <div class="toolbar">
          <el-tag v-if="auth.role === 'PATIENT'" type="success" effect="light">患者 {{ workflow.patient.realName }}</el-tag>
          <el-badge class="notification-badge" :value="notifications.unreadCount" :hidden="notifications.unreadCount === 0" :max="99">
            <el-button class="notification-trigger" @click="openNotifications">
              <el-icon><Bell /></el-icon>
              <span>通知中心</span>
            </el-button>
          </el-badge>
          <el-button :icon="SwitchButton" type="danger" plain @click="logout">退出</el-button>
        </div>
      </el-header>
      <el-main class="main-area">
        <el-alert
          v-if="route.query.reason === 'forbidden'"
          class="route-alert"
          type="warning"
          :closable="false"
          show-icon
          title="权限不足，已返回当前角色首页"
          description="当前账号角色不能访问刚才的页面，请切换到有权限的账号后再操作。"
        />
        <RouterView />
      </el-main>
    </el-container>
    <NotificationCenter v-model="notificationVisible" />
    <el-drawer v-model="mobileDrawerVisible" title="功能导航" direction="ltr" size="min(280px, 82vw)">
      <el-menu
        :default-active="String(route.name || '')"
        router
        @select="mobileDrawerVisible = false"
      >
        <el-sub-menu v-for="[group, items] in grouped" :key="group" :index="group">
          <template #title>
            <el-icon><component :is="items[0].icon" /></el-icon>
            <span>{{ group }}</span>
          </template>
          <el-menu-item v-for="item in items" :key="item.key" :index="item.key" :route="item.path">
            <el-icon><component :is="item.icon" /></el-icon>
            <template #title>{{ item.title }}</template>
          </el-menu-item>
        </el-sub-menu>
      </el-menu>
    </el-drawer>
  </el-container>
</template>

<style scoped src="./ShellLayout.css"></style>
<style scoped src="./ShellLayout.profile.css"></style>
