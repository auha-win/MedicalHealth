<script setup lang="ts">
// 独立预览入口：后端未启动时，直接渲染真实的 TriageAgentPanel 组件，便于查看 AI 导诊页面。
// 不改动仓库原有路由与权限逻辑，仅新增一个免登录的查看页面。
import { ref } from "vue";
import TriageAgentPanel from "../components/ai/TriageAgentPanel.vue";

const token = ref("preview-token-no-backend");
const registered = ref<Record<string, any> | null>(null);

function onRegistered(payload: Record<string, any>) {
  registered.value = payload;
}
</script>

<template>
  <main class="triage-preview-shell">
    <header class="preview-head">
      <div>
        <div class="preview-kicker">AI 导诊 · 页面预览</div>
        <h1>患者端 · AI 智能导诊助手</h1>
        <p class="preview-sub">
          当前为免登录预览模式，直接渲染仓库中的 <code>TriageAgentPanel.vue</code>。后端未启动时，"发送问诊"会因接口不可用而报错，这属于预期现象。
        </p>
      </div>
    </header>

    <TriageAgentPanel :token="token" @registered="onRegistered" />

    <section v-if="registered" class="preview-result">
      <h2>挂号事件回调数据</h2>
      <pre>{{ JSON.stringify(registered, null, 2) }}</pre>
    </section>
  </main>
</template>

<style scoped>
.triage-preview-shell {
  max-width: 880px;
  margin: 0 auto;
  padding: 28px 20px 60px;
}

.preview-head {
  margin-bottom: 20px;
}

.preview-kicker {
  display: inline-block;
  margin-bottom: 10px;
  padding: 5px 12px;
  border-radius: 99px;
  background: #e6f2ff;
  color: #1d4ed8;
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.04em;
}

.preview-head h1 {
  margin: 0;
  font-size: 26px;
  font-weight: 700;
  color: #162b40;
}

.preview-sub {
  margin: 10px 0 0;
  font-size: 13.5px;
  line-height: 1.7;
  color: #5b7083;
}

.preview-sub code {
  padding: 1px 6px;
  border-radius: 5px;
  background: #f1f5f9;
  color: #0f766e;
  font-size: 12.5px;
}

.preview-result {
  margin-top: 20px;
  padding: 16px;
  border-radius: 12px;
  border: 1px solid #d9e6f5;
  background: #fbfdff;
}

.preview-result h2 {
  margin: 0 0 10px;
  font-size: 14px;
  color: #334e68;
}

.preview-result pre {
  margin: 0;
  overflow-x: auto;
  font-size: 12px;
  color: #334e68;
}
</style>
