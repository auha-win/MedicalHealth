<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { ElMessage } from "element-plus";
import { Location, Lock, Phone, Refresh, UserFilled } from "@element-plus/icons-vue";
import { authApi, patientApi } from "../api/services";
import { roleOptions } from "../config/menu";
import { useAuthStore } from "../stores/auth";
import { useWorkflowStore } from "../stores/workflow";
import type { CaptchaChallenge, PatientDraft, RoleCode } from "../types";
import { demoResidentIdCard, isValidResidentIdCard, normalizeResidentIdCard } from "../utils/idCard";

const router = useRouter();
const route = useRoute();
const auth = useAuthStore();
const workflow = useWorkflowStore();

const remembered = (() => {
  try {
    return JSON.parse(localStorage.getItem("cloudclinic.rememberedLogin") || "{}") as Partial<{
      account: string;
      loginScope: "PATIENT" | "STAFF";
      staffRole: RoleCode;
      tenantId: string;
    }>;
  } catch {
    return {};
  }
})();

const loginScope = ref<"PATIENT" | "STAFF">(remembered.loginScope || "PATIENT");
const staffRole = ref<RoleCode>(remembered.staffRole || "DOCTOR");
const patientMode = ref<"register" | "login">("register");
const programmaticModeSwitch = ref(false);
const loading = ref(false);
const captchaLoading = ref(false);
const captcha = reactive<CaptchaChallenge>({ captchaId: "", imageDataUri: "", expiresInSeconds: 0 });
const loginForm = reactive({
  account: remembered.account || "",
  password: "",
  tenantId: remembered.tenantId || "default",
  remember: true,
  captcha: ""
});
const registerPassword = ref("");
const legacyDemoIdCard = "110101199001010007";
const initialRegisterIdCard = workflow.patient.idDocumentNo && workflow.patient.idDocumentNo !== legacyDemoIdCard && isValidResidentIdCard(workflow.patient.idDocumentNo)
  ? workflow.patient.idDocumentNo
  : demoResidentIdCard(workflow.patient.phone);
const registerForm = reactive<PatientDraft>({
  ...workflow.patient,
  realName: "",
  phone: "",
  idDocumentNo: "",
  address: "",
  idDocumentType: workflow.patient.idDocumentType || "ID_CARD"
});

const staffRoleOptions = computed(() => roleOptions.filter((item) => item.code !== "PATIENT"));
const currentStaffRole = computed(() => staffRoleOptions.value.find((item) => item.code === staffRole.value) || staffRoleOptions.value[0]);
const currentAuthStage = computed(() => {
  if (loginScope.value === "PATIENT") return patientMode.value === "register" ? "patient-register" : "patient-login";
  return "staff-login";
});
const currentSubmitText = computed(() => {
  if (loginScope.value === "PATIENT") return patientMode.value === "register" ? "提交注册" : "登录并进入患者端";
  return "登录并进入控制台";
});
const MOBILE_PHONE_PATTERN = /^1[3-9]\d{9}$/;

function defaultStaffAccount(role: RoleCode) {
  return roleOptions.find((item) => item.code === role)?.username || "";
}

function applyStaffRoleAccount() {
  if (loginScope.value !== "STAFF") return;
  loginForm.account = defaultStaffAccount(staffRole.value);
  loginForm.password = "";
  loginForm.captcha = "";
}

async function refreshCaptcha() {
  captchaLoading.value = true;
  try {
    const result = await authApi.captcha();
    captcha.captchaId = result.captchaId;
    captcha.imageDataUri = result.imageDataUri;
    captcha.expiresInSeconds = result.expiresInSeconds;
    loginForm.captcha = "";
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : "验证码加载失败");
  } finally {
    captchaLoading.value = false;
  }
}

function syncRegisterDraft() {
  workflow.patient = { ...workflow.patient, ...registerForm, phone: registerForm.phone || workflow.patient.phone, idDocumentType: registerForm.idDocumentType, idDocumentNo: registerForm.idDocumentNo };
}

function validateResidentIdCard() {
  if (registerForm.idDocumentType !== "ID_CARD") throw new Error("当前阶段仅支持居民身份证注册");
  if (!isValidResidentIdCard(registerForm.idDocumentNo)) throw new Error("请输入有效的居民身份证号");
  registerForm.idDocumentNo = normalizeResidentIdCard(registerForm.idDocumentNo);
}

function validatePatientPhone(phone: string) {
  if (!MOBILE_PHONE_PATTERN.test(phone.trim())) throw new Error("请输入有效的患者手机号");
}

function fillDemoResidentIdCard() {
  registerForm.idDocumentNo = demoResidentIdCard(`${registerForm.phone || ""}-${Date.now()}-${Math.random()}`);
}


function persistRememberedLogin() {
  if (!loginForm.remember) {
    localStorage.removeItem("cloudclinic.rememberedLogin");
    return;
  }
  localStorage.setItem("cloudclinic.rememberedLogin", JSON.stringify({ account: loginForm.account, loginScope: loginScope.value, staffRole: staffRole.value, tenantId: loginForm.tenantId }));
}

async function submitPatientLogin() {
  if (!loginForm.account.trim()) throw new Error("请输入患者手机号");
  validatePatientPhone(loginForm.account);
  if (!loginForm.password.trim()) throw new Error("请输入密码");
  if (!captcha.captchaId || !loginForm.captcha.trim()) throw new Error("请填写验证码");
  await auth.login("PATIENT", loginForm.account.trim(), loginForm.password, captcha.captchaId, loginForm.captcha);
}

async function submitPatientRegister() {
  if (!registerForm.realName.trim()) throw new Error("请输入患者姓名");
  if (!registerForm.phone.trim()) throw new Error("请输入患者手机号");
  validatePatientPhone(registerForm.phone);
  if (!registerPassword.value.trim()) throw new Error("请输入密码");
  if (!registerForm.birthDate) throw new Error("请选择出生日期");
  if (!captcha.captchaId || !loginForm.captcha.trim()) throw new Error("请填写验证码");
  validateResidentIdCard();
  syncRegisterDraft();
  await patientApi.register(workflow.patient, registerPassword.value, captcha.captchaId, loginForm.captcha.trim());
  loginForm.account = registerForm.phone.trim();
  loginForm.password = registerPassword.value;
  loginForm.captcha = "";
  programmaticModeSwitch.value = true;
  patientMode.value = "login";
  await refreshCaptcha();
  ElMessage.success("注册成功，请输入验证码完成登录");
  return;
}

async function submitStaffLogin() {
  if (!loginForm.account.trim()) throw new Error("请输入账号");
  if (!loginForm.password.trim()) throw new Error("请输入密码");
  if (!captcha.captchaId || !loginForm.captcha.trim()) throw new Error("请填写验证码");
  await auth.login(staffRole.value, loginForm.account.trim(), loginForm.password, captcha.captchaId, loginForm.captcha);
}

async function submitLogin() {
  loading.value = true;
  try {
    if (loginScope.value === "PATIENT") {
      if (patientMode.value === "register") {
        await submitPatientRegister();
        return;
      }
      await submitPatientLogin();
      persistRememberedLogin();
      workflow.syncPatientSession(auth.token);
      await workflow.loadPatientProfile(auth.token).catch(() => { workflow.patientToken = auth.token; });
      await workflow.refreshPatientDashboard();
      await router.push("/app/patient-portal");
      return;
    }

    await submitStaffLogin();
    persistRememberedLogin();
    workflow.resetPatient();
    const redirect = typeof route.query.redirect === "string" && auth.canAccessPath(route.query.redirect)
      ? route.query.redirect
      : auth.nextLanding();
    await router.push(redirect);
  } catch (error: any) {
    ElMessage.error(error?.response?.data?.message || error?.message || "登录失败，请检查账号、密码和验证码");
    await refreshCaptcha();
  } finally {
    loading.value = false;
  }
}

watch(staffRole, () => {
  applyStaffRoleAccount();
});

watch(loginScope, (scope) => {
  if (scope === "STAFF") {
    applyStaffRoleAccount();
  } else {
    loginForm.account = remembered.loginScope === "PATIENT" && remembered.account ? remembered.account : "";
    loginForm.password = "";
    loginForm.captcha = "";
  }
});

watch(patientMode, (mode) => {
  if (programmaticModeSwitch.value) {
    programmaticModeSwitch.value = false;
    return;
  }
  if (loginScope.value !== "PATIENT" || mode !== "login") return;
  if (remembered.loginScope === "PATIENT" && remembered.account) {
    loginForm.account = remembered.account;
  } else if (!MOBILE_PHONE_PATTERN.test(loginForm.account.trim())) {
    loginForm.account = "";
  }
  loginForm.password = "";
  loginForm.captcha = "";
});

onMounted(() => {
  if (loginScope.value === "STAFF" && !loginForm.account) applyStaffRoleAccount();
  refreshCaptcha();
});
</script>

<template>
  <main class="login-shell">
    <div class="floating-role-switcher" aria-label="入口类型">
      <span class="role-switcher-label">入口类型</span>
      <el-radio-group v-model="loginScope" class="segmented-control role-segmented">
        <el-radio-button value="PATIENT">患者</el-radio-button>
        <el-radio-button value="STAFF">工作人员</el-radio-button>
      </el-radio-group>
    </div>

    <section class="morph-container" :class="{ 'is-mobile-mockup': loginScope === 'PATIENT', 'is-pc-terminal': loginScope === 'STAFF' }">
      <!-- iPhone 硬件外壳 -->
      <div class="phone-frame">
        <div class="phone-screen">
          <div class="dynamic-island" aria-hidden="true"></div>
          <!-- 屏幕内容（滚动区） -->
          <div class="phone-scroll">
            <div class="phone-content">
              <div class="pc-brand-panel">
                <div class="brand-kicker">CloudClinic OS</div>
                <h1>门诊全流程工作台</h1>
                <p class="brand-copy">以身份安全为入口，串联挂号、问诊、医技、开方与结算，让每一次诊疗都有迹可循。</p>
                <div class="flow-diagram" aria-hidden="true">
                  <div class="flow-track"></div>
                  <ol class="flow-steps">
                    <li><span class="flow-node"></span><span class="flow-label">挂号</span></li>
                    <li><span class="flow-node"></span><span class="flow-label">问诊</span></li>
                    <li><span class="flow-node is-active"></span><span class="flow-label">医技</span></li>
                    <li><span class="flow-node"></span><span class="flow-label">开方</span></li>
                    <li><span class="flow-node"></span><span class="flow-label">结算</span></li>
                  </ol>
                </div>
                <div class="brand-signature">
                  <span class="signature-rule"></span>
                  <span class="signature-text">以身份为入口 · 以流程为骨架</span>
                </div>
                <div class="staff-status-strip">
                  <span class="secure-dot"></span>
                  <span class="status-strip-text">身份 · 权限 · 审计 · 留痕</span>
                </div>
              </div>

              <div class="form-panel">
                <!-- 注册页头图：把「创建账户」做成品牌色渐变卡 + 三步提示，替代原来的纯文字标题 -->
                <header v-if="currentAuthStage === 'patient-register'" class="register-hero">
                  <div class="register-hero-top">
                    <span class="register-hero-badge">首次就诊 · 新用户</span>
                    <h2>创建患者账户</h2>
                    <p class="register-hero-desc">完成下方 3 步填写，即可预约挂号、门诊缴费与查看报告</p>
                  </div>
                </header>
                <header v-else class="form-panel-head">
                  <div v-if="loginScope === 'STAFF'" class="staff-secure-mark">
                    <span class="secure-dot"></span>
                    <span>安全认证 · 权限隔离 · 审计留痕</span>
                  </div>
                  <h2>{{ loginScope === 'PATIENT' ? (patientMode === 'register' ? '创建患者账户' : '欢迎回来') : '工作人员登录' }}</h2>
                  <p class="muted">{{ loginScope === 'PATIENT' ? (patientMode === 'register' ? '居民身份证注册 · 注册后登录患者端' : '使用注册手机号与密码登录患者端') : '统一身份认证 · 进入门诊工作台' }}</p>
                </header>
                <el-alert v-if="route.query.reason === 'expired'" type="warning" :closable="false" show-icon title="登录已失效，请重新登录" />

                <el-form class="login-form" label-position="top" @submit.prevent>
                  <el-form-item v-if="loginScope === 'PATIENT'" label="患者模式" class="mode-segment-item">
                    <el-radio-group v-model="patientMode" class="segmented-control segmented-control-mode">
                      <el-radio-button value="register">快速注册</el-radio-button>
                      <el-radio-button value="login">登录</el-radio-button>
                    </el-radio-group>
                  </el-form-item>

                  <div class="login-options">
                    <div class="remember-switch">
                      <el-switch v-model="loginForm.remember" inline-prompt active-text="开" inactive-text="关" />
                      <span>记住登录</span>
                    </div>
                    <span class="login-tenant-chip"><el-icon><Refresh /></el-icon> {{ loginScope === 'PATIENT' ? '患者端' : currentStaffRole?.label }}</span>
                  </div>

                  <div class="form-stage">
                    <transition name="fade-slide" mode="out-in">
                      <section v-if="currentAuthStage === 'patient-login'" key="patient-login" class="stage-pane">
                        <div class="field-card">
                          <el-form-item label="手机号">
                            <el-input v-model="loginForm.account" :prefix-icon="Phone" placeholder="请输入患者手机号" autocomplete="username" />
                          </el-form-item>
                          <el-form-item label="密码">
                            <el-input v-model="loginForm.password" :prefix-icon="Lock" type="password" show-password placeholder="请输入密码" autocomplete="current-password" />
                          </el-form-item>
                          <el-form-item label="验证码">
                            <div class="captcha-row">
                              <el-input v-model="loginForm.captcha" placeholder="请输入验证码" />
                                <button type="button" class="captcha-box" :disabled="captchaLoading" title="点击刷新验证码" aria-label="刷新验证码" @click="refreshCaptcha">
                                  <img v-if="captcha.imageDataUri" class="captcha-image" :src="captcha.imageDataUri" alt="验证码" />
                                </button>
                            </div>
                          </el-form-item>
                        </div>
                      </section>

                      <section v-else-if="currentAuthStage === 'patient-register'" key="patient-register" class="stage-pane">
                        <div class="register-card">
                          <div class="field-group">
                            <div class="field-group-label">基本信息</div>
                            <div class="mini-form-grid">
                              <el-form-item label="姓名"><el-input v-model="registerForm.realName" placeholder="患者真实姓名" /></el-form-item>
                              <el-form-item label="手机号"><el-input v-model="registerForm.phone" placeholder="用于患者登录" /></el-form-item>
                              <el-form-item label="密码"><el-input v-model="registerPassword" type="password" show-password placeholder="用于患者登录" /></el-form-item>
                              <el-form-item label="性别">
                                <el-select v-model="registerForm.gender" class="full-width" popper-class="clinselect-popper"><el-option label="女" value="FEMALE" /><el-option label="男" value="MALE" /><el-option label="未知" value="UNKNOWN" /></el-select>
                              </el-form-item>
                              <el-form-item label="出生日期"><el-date-picker v-model="registerForm.birthDate" type="date" value-format="YYYY-MM-DD" class="full-width" /></el-form-item>
                              <el-form-item label="证件类型">
                                <el-select v-model="registerForm.idDocumentType" class="full-width" popper-class="clinselect-popper"><el-option label="居民身份证" value="ID_CARD" /><el-option label="护照（暂不开放）" value="PASSPORT" disabled /><el-option label="其他证件（暂不开放）" value="OTHER" disabled /></el-select>
                              </el-form-item>
                            </div>
                          </div>
                          <div class="field-group">
                            <div class="field-group-label">身份信息</div>
                            <el-form-item label="居民身份证号">
                              <div class="id-card-row">
                                <el-input v-model="registerForm.idDocumentNo" placeholder="18位身份证号" />
                                <el-button class="demo-button" @click="fillDemoResidentIdCard">生成合法示例</el-button>
                              </div>
                            </el-form-item>
                            <el-form-item label="地址"><el-input v-model="registerForm.address" placeholder="可选" :prefix-icon="Location" /></el-form-item>
                          </div>
                          <div class="field-group">
                            <div class="field-group-label">安全验证</div>
                            <el-form-item label="验证码">
                              <div class="captcha-row">
                                <el-input v-model="loginForm.captcha" placeholder="请输入验证码" />
                                <button type="button" class="captcha-box" :disabled="captchaLoading" aria-label="刷新验证码" @click="refreshCaptcha">
                                  <img v-if="captcha.imageDataUri" class="captcha-image" :src="captcha.imageDataUri" alt="验证码" />
                                  </button>
                              </div>
                            </el-form-item>
                          </div>
                        </div>
                      </section>

                      <section v-else key="staff-login" class="stage-pane">
                        <div class="field-card">
                          <el-form-item label="工作角色">
                            <el-select v-model="staffRole" class="full-width" popper-class="clinselect-popper">
                              <el-option v-for="item in staffRoleOptions" :key="item.code" :label="item.label" :value="item.code" />
                            </el-select>
                          </el-form-item>
                          <el-form-item label="用户名/邮箱">
                            <el-input v-model="loginForm.account" :prefix-icon="UserFilled" :placeholder="`请输入${currentStaffRole?.label || '账号'}`" autocomplete="username" />
                          </el-form-item>
                          <el-form-item label="密码">
                            <el-input v-model="loginForm.password" :prefix-icon="Lock" type="password" show-password placeholder="请输入密码" autocomplete="current-password" />
                          </el-form-item>
                          <el-form-item label="验证码">
                            <div class="captcha-row">
                              <el-input v-model="loginForm.captcha" placeholder="请输入验证码" />
                                <button type="button" class="captcha-box" :disabled="captchaLoading" title="点击刷新验证码" aria-label="刷新验证码" @click="refreshCaptcha">
                                  <img v-if="captcha.imageDataUri" class="captcha-image" :src="captcha.imageDataUri" alt="验证码" />
                                </button>
                            </div>
                          </el-form-item>
                        </div>
                      </section>
                    </transition>
                  </div>

                  <el-button type="primary" size="large" class="login-submit" :loading="loading" :disabled="loading" @click="submitLogin">
                    {{ currentSubmitText }}
                  </el-button>
                </el-form>
              </div>
            </div>
          </div>
          <div class="home-indicator" aria-hidden="true"></div>
        </div>
      </div>
    </section>

    <div class="login-version">东软云医院 · 智慧诊疗平台</div>
  </main>
</template>

<style scoped src="./LoginView.css"></style>
<style src="./LoginView.global.css"></style>
