<script lang="ts">
import { Wallet } from "@element-plus/icons-vue";
import { defineComponent, type PropType } from "vue";
import type { PatientPortalContext } from "./usePatientPortal";
export default defineComponent({
    name: "PatientPortalBillingTab",
    components: { Wallet },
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
              <h3>缴费与发票状态</h3>
              <span class="tab-section-sub">查看费用明细、支付与发票</span>
            </div>
            <div class="metric-row">
              <div class="metric-item metric-unpaid"><span class="muted">待缴费</span><strong>{{ unpaidBills.length }}</strong></div>
              <div class="metric-item metric-paid"><span class="muted">已支付</span><strong>{{ paidBills.length }}</strong></div>
            </div>
            <div class="selected-line">
              <el-icon><Wallet /></el-icon>
              <span>挂号费：{{ registrationPaymentText }}</span>
            </div>
            <div v-if="workflow.bills.length" class="record-list">
              <article v-for="bill in workflow.bills" :key="bill.id" class="bill-card">
                <div class="bill-card-head">
                  <strong>{{ billDisplayTitle(bill) }}</strong>
                  <span class="bill-amount">￥{{ amount(bill) }}</span>
                </div>
                <span class="bill-no">{{ billCardSubtitle(bill) }}</span>
                <div class="record-tags">
                  <el-tag :type="billTagType(bill.status)">{{ formatPaymentStatus(bill.status) }}</el-tag>
                  <el-tag type="info">{{ billTitle(bill) }}</el-tag>
                  <el-tag v-if="Number(bill.refundedAmount || 0) > 0" type="info">
                    已退 ￥{{ Number(bill.refundedAmount || 0).toFixed(2) }}
                  </el-tag>
                  <el-tag v-if="invoiceSummary(bill)" type="success">{{ invoiceSummary(bill) }}</el-tag>
                  <el-button size="small" plain @click.stop="openBillDetail(bill)">查看详情</el-button>
                  <el-button v-if="bill.status === 'UNPAID'" size="small" type="primary" :loading="patientAction === `pay-${bill.id}`" :disabled="Boolean(patientAction) || workflow.busy" @click="payBill(bill)">确认支付</el-button>
                </div>
              </article>
            </div>
            <el-empty v-else description="暂无费用记录">
              <el-button type="primary" plain @click="handlePortalAction('register')">去挂号</el-button>
            </el-empty>
          </div>
</template>
