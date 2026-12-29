<script setup lang="ts">
/**
 * 电子就诊码。
 *
 * 内容为「病历号 + 患者ID」的本地二维码，仅用于演示自助机扫码流程，
 * 不对接医院真实扫码网关，因此界面上明确标注「演示用」。
 * 二维码完全在浏览器本地生成，不上传患者信息。
 */
import { useVisitCode } from "../../utils/visitCode";

const props = defineProps<{
  /** 病历号（patientNo），展示与编码的主标识 */
  recordNo: string;
  /** 患者ID，用于保证二维码内容在病历号缺失时仍唯一 */
  patientId?: number | string;
  /** 姓名，仅展示 */
  name?: string;
}>();

const emit = defineEmits<{ (e: "close"): void }>();

const { dataUrl, failed, displayCode } = useVisitCode(
  () => props.recordNo,
  () => props.patientId
);
</script>

<template>
  <div class="visit-code-overlay" @click.self="emit('close')">
    <div class="visit-code-sheet" role="dialog" aria-modal="true" aria-label="电子就诊码">
      <div class="visit-code-head">
        <div>
          <span class="visit-code-kicker">智慧云医院</span>
          <h3>电子就诊码</h3>
        </div>
        <button type="button" class="visit-code-close" aria-label="关闭" @click="emit('close')">×</button>
      </div>

      <div class="visit-code-body">
        <div v-if="dataUrl" class="visit-code-qr">
          <img :src="dataUrl" :alt="`就诊码 ${displayCode}`" width="200" height="200" />
        </div>
        <div v-else class="visit-code-qr is-empty" role="status">
          {{ failed ? "二维码生成失败，请使用下方编号" : "未获取到就诊编号" }}
        </div>

        <p class="visit-code-no">{{ displayCode || "未建档" }}</p>
        <p v-if="name" class="visit-code-name">{{ name }}</p>

        <ul class="visit-code-tips">
          <li>自助机、药房窗口扫码即可调取就诊信息</li>
          <li>截图无效，请现场打开本页面</li>
        </ul>
      </div>

      <p class="visit-code-disclaimer">演示用二维码，内容为本地生成的病历号，未接入医院真实扫码网关</p>
    </div>
  </div>
</template>

<style scoped>
.visit-code-overlay {
  position: fixed;
  inset: 0;
  z-index: 3000;
  display: flex;
  align-items: flex-end;
  justify-content: center;
  padding: 16px;
  background: rgba(15, 23, 32, 0.52);
}

.visit-code-sheet {
  width: min(100%, 360px);
  padding: 20px 20px 16px;
  border-radius: 24px;
  background: #ffffff;
  box-shadow: 0 24px 60px rgba(15, 23, 32, 0.28);
}

.visit-code-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.visit-code-kicker {
  display: block;
  color: var(--ink-2);
  font-size: var(--fs-xs);
  font-weight: 700;
  letter-spacing: 0.08em;
}

.visit-code-head h3 {
  margin: 4px 0 0;
  color: var(--ink-strong);
  font-size: var(--fs-xl);
  font-weight: 800;
}

.visit-code-close {
  flex-shrink: 0;
  width: var(--touch-min);
  height: var(--touch-min);
  border: none;
  border-radius: 999px;
  background: #f2f2f7;
  color: var(--ink-strong);
  font-size: 24px;
  line-height: 1;
  cursor: pointer;
}

.visit-code-body {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  margin-top: 14px;
}

.visit-code-qr {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 12px;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: #ffffff;
}

.visit-code-qr img {
  display: block;
  width: 200px;
  height: 200px;
}

.visit-code-qr.is-empty {
  width: 224px;
  height: 224px;
  color: var(--ink-2);
  font-size: var(--fs-sm);
  text-align: center;
}

.visit-code-no {
  margin: 4px 0 0;
  color: var(--ink-strong);
  font-size: var(--fs-lg);
  font-weight: 800;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.02em;
  word-break: break-all;
  text-align: center;
}

.visit-code-name {
  margin: 0;
  color: var(--ink-2);
  font-size: var(--fs-base);
}

.visit-code-tips {
  margin: 6px 0 0;
  padding: 0 0 0 18px;
  color: var(--ink-2);
  font-size: var(--fs-sm);
  line-height: 1.7;
}

.visit-code-disclaimer {
  margin: 14px 0 0;
  padding-top: 12px;
  border-top: 1px solid var(--line);
  color: var(--ink-3);
  font-size: var(--fs-xs);
  line-height: 1.5;
  text-align: center;
}

@media (min-width: 768px) {
  .visit-code-overlay {
    align-items: center;
  }
}
</style>
