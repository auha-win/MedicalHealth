# -*- coding: utf-8 -*-
"""
WebRunner 性能测试脚本：T4-1 AI 导诊（POST /api/ai/agent/triage/chat）。

对应本组负责的“AI 导诊”部分。脚本不做登录、不确认挂号，只压首轮导诊对话；
每次请求带唯一的 perf 消息，避免任何按内容缓存影响结论。
当前环境为 SPRING_AI（真实 DeepSeek），因此时延包含外部模型/Tool Calling 耗时；
报告需明确标注 AI_MODE，不能把本结果外推为纯内部服务耗时。

运行前：把患者 accessToken 写入同目录 patient-token.txt，或设置
CLOUDCLINIC_ACCESS_TOKEN / CLOUDCLINIC_TOKEN_FILE。

场景：阶梯负载 2 -> 5 -> 10 虚拟用户，每阶梯 30 秒（AI 调用成本高，保守加压）。
"""
import os
import uuid

from webrunnercore import *

BASE_URL = os.environ.get("CLOUDCLINIC_BASE_URL", "http://127.0.0.1:8080").rstrip("/")
DEFAULT_TOKEN_FILE = r"D:\实训\scripts\perf\webrunner\patient-token.txt"
TOKEN_FILE = os.environ.get("CLOUDCLINIC_TOKEN_FILE", DEFAULT_TOKEN_FILE)


def load_patient_token():
    token = (os.environ.get("CLOUDCLINIC_ACCESS_TOKEN") or "").strip()
    if not token and os.path.exists(TOKEN_FILE):
        with open(TOKEN_FILE, "r", encoding="utf-8") as source:
            token = source.read().strip()
    if not token:
        raise RuntimeError(
            "缺少患者 accessToken：请写入 %s 或设置 CLOUDCLINIC_ACCESS_TOKEN" % TOKEN_FILE
        )
    return token


class 测试负载(WebLoadMachine):
    负载名称 = "AI导诊-本机"

    测试机 = [
        {
            "ip地址": "127.0.0.1",
            "端口": 50000,
            "节点数": 1,
            "主节点": True,
        },
    ]


class 测试场景(WebScenario):
    场景名称 = "AI导诊阶梯负载2-5-10"

    模式 = "阶梯负载"
    参数 = [
        {"用户数": 2, "创建速率": 1, "运行时长": 30},
        {"用户数": 5, "创建速率": 1, "运行时长": 30},
        {"用户数": 10, "创建速率": 2, "运行时长": 30},
    ]


class 服务等级协议(WebSLA):
    名称 = "AI导诊SLA"

    启用 = False
    规则 = [
        {
            "指标": "请求平均响应时间/毫秒",
            "最小值": 0,
            "最大值": 60000,
            "动作": "告警日志",
        },
    ]


class TriageChatTransaction(SerialTransaction):
    def __init__(self, parent: "User") -> None:
        super().__init__(parent)

    @property
    def transaction(self):
        return "TriageChat"

    @task
    def triage_chat(self):
        payload = {
            "message": "咳嗽两天，无发热，无过敏史，想咨询挂哪个科室（perf-%s）"
            % uuid.uuid4().hex[:8],
            "chiefComplaint": "咳嗽两天",
            "visitPurpose": "首次就诊",
        }
        headers = {
            "Authorization": "Bearer %s" % self.user.token,
            "Accept": "application/json",
            "X-Trace-Id": "webrunner-triage-%s-%s"
            % (getattr(self.user, "uid", "na"), uuid.uuid4().hex[:12]),
        }
        response = self.post(
            BASE_URL + "/api/ai/agent/triage/chat",
            headers=headers,
            json=payload,
            name="triage_chat",
            timeout=180,
        )
        result = self.get_checkpoint(
            ["http_200", "biz_success", "triage_scenario", "triage_stage"],
            response=response,
        )
        if result is False:
            raise RuntimeError("triage chat checkpoint failed")


class WebrunnerAction(BrowserAction):
    def __init__(self, parent: "User") -> None:
        super().__init__(parent)

    @task(1)
    @transaction("TriageChat")
    def triage_chat(self):
        TriageChatTransaction(self).run()


class WebrunnerUser(CFastHttpUser):
    host = ""
    tasks = [WebrunnerAction]

    def __init__(self, *args, **kwargs) -> None:
        super().__init__(*args, **kwargs)

    def on_start(self):
        self.token = load_patient_token()
        self.set_checkpoint("http_200", CheckMode.Status_code, 200)
        self.set_checkpoint("biz_success", CheckMode.Json, "SUCCESS", jsonpath="$.code")
        self.set_checkpoint(
            "triage_scenario", CheckMode.Json, "TRIAGE_AGENT", jsonpath="$.data.scenario"
        )
        self.set_checkpoint(
            "triage_stage", CheckMode.Json, "TRIAGE_CHAT", jsonpath="$.data.stage"
        )
        super().on_start()
