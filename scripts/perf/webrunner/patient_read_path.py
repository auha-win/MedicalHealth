# -*- coding: utf-8 -*-
"""
WebRunner 性能测试脚本：患者服务读链路（认证 + 患者档案 + 科室/排班热读）。

对应本组负责的“患者相关”部分。使用患者演示账号签发一次 accessToken，
脚本只复用该 Token，不在压测循环里做验证码登录。

运行前：
  1. 登录 http://127.0.0.1:8080，把 accessToken 写入同目录的 patient-token.txt；
     也可以通过环境变量 CLOUDCLINIC_TOKEN_FILE 指定文件，或直接设置
     CLOUDCLINIC_ACCESS_TOKEN。
  2. 在 WebRunner「脚本管理/测试引擎」上传本脚本并启动测试。

场景：阶梯负载 10 -> 30 -> 50 虚拟用户，每阶梯 30 秒。
受当前 WebRunner 试用授权 max_user=50、max_node=1 限制，不使用 100 虚拟用户。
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


def request_headers(token, trace_tag):
    return {
        "Authorization": "Bearer %s" % token,
        "Accept": "application/json",
        "X-Trace-Id": "webrunner-%s-%s" % (trace_tag, uuid.uuid4().hex[:12]),
    }


def verify_checkpoints(transaction, response, names):
    """WebRunner 检查点失败时返回 False；抛出异常确保计入失败请求。"""
    result = transaction.get_checkpoint(names, response=response)
    if result is False:
        raise RuntimeError("checkpoint failed: %s" % ",".join(names))


class 测试负载(WebLoadMachine):
    负载名称 = "患者读链路-本机"

    测试机 = [
        {
            "ip地址": "127.0.0.1",
            "端口": 50000,
            "节点数": 1,
            "主节点": True,
        },
    ]


class 测试场景(WebScenario):
    场景名称 = "患者读接口阶梯负载10-30-50"

    模式 = "阶梯负载"
    参数 = [
        {"用户数": 10, "创建速率": 5, "运行时长": 30},
        {"用户数": 30, "创建速率": 10, "运行时长": 30},
        {"用户数": 50, "创建速率": 10, "运行时长": 30},
    ]


class 服务等级协议(WebSLA):
    名称 = "患者读链路SLA"

    启用 = False
    规则 = [
        {
            "指标": "请求平均响应时间/毫秒",
            "最小值": 0,
            "最大值": 3000,
            "动作": "告警日志",
        },
    ]


class AuthMeTransaction(SerialTransaction):
    def __init__(self, parent: "User") -> None:
        super().__init__(parent)

    @property
    def transaction(self):
        return "AuthMe"

    @task
    def auth_me(self):
        response = self.get(
            BASE_URL + "/api/auth/me",
            headers=request_headers(self.user.token, "auth-me"),
            name="auth_me",
            timeout=20,
        )
        verify_checkpoints(self, response, ["http_200", "biz_success", "role_patient"])


class PatientInfoTransaction(SerialTransaction):
    def __init__(self, parent: "User") -> None:
        super().__init__(parent)

    @property
    def transaction(self):
        return "PatientInfo"

    @task
    def patient_info(self):
        response = self.get(
            BASE_URL + "/api/patient/info",
            headers=request_headers(self.user.token, "patient-info"),
            name="patient_info",
            timeout=20,
        )
        verify_checkpoints(self, response, ["http_200", "biz_success"])


class PatientProfileTransaction(SerialTransaction):
    def __init__(self, parent: "User") -> None:
        super().__init__(parent)

    @property
    def transaction(self):
        return "PatientProfile"

    @task
    def patient_profile(self):
        response = self.get(
            BASE_URL + "/api/patient/profile",
            headers=request_headers(self.user.token, "patient-profile"),
            name="patient_profile",
            timeout=20,
        )
        verify_checkpoints(self, response, ["http_200", "biz_success"])


class CatalogDepartmentsTransaction(SerialTransaction):
    def __init__(self, parent: "User") -> None:
        super().__init__(parent)

    @property
    def transaction(self):
        return "CatalogDepartments"

    @task
    def catalog_departments(self):
        response = self.get(
            BASE_URL + "/api/catalog/departments",
            headers=request_headers(self.user.token, "catalog-departments"),
            name="catalog_departments",
            timeout=20,
        )
        verify_checkpoints(self, response, ["http_200", "biz_success"])


class CatalogSchedulesTransaction(SerialTransaction):
    def __init__(self, parent: "User") -> None:
        super().__init__(parent)

    @property
    def transaction(self):
        return "CatalogSchedules"

    @task
    def catalog_schedules(self):
        response = self.get(
            BASE_URL + "/api/catalog/schedules/available",
            headers=request_headers(self.user.token, "catalog-schedules"),
            name="catalog_schedules",
            timeout=20,
        )
        verify_checkpoints(self, response, ["http_200", "biz_success"])


class WebrunnerAction(BrowserAction):
    def __init__(self, parent: "User") -> None:
        super().__init__(parent)

    @task(1)
    @transaction("AuthMe")
    def auth_me(self):
        AuthMeTransaction(self).run()

    @task(1)
    @transaction("PatientInfo")
    def patient_info(self):
        PatientInfoTransaction(self).run()

    @task(1)
    @transaction("PatientProfile")
    def patient_profile(self):
        PatientProfileTransaction(self).run()

    @task(1)
    @transaction("CatalogDepartments")
    def catalog_departments(self):
        CatalogDepartmentsTransaction(self).run()

    @task(1)
    @transaction("CatalogSchedules")
    def catalog_schedules(self):
        CatalogSchedulesTransaction(self).run()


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
            "role_patient", CheckMode.Json, "PATIENT", jsonpath="$.data.activeRole"
        )
        super().on_start()
