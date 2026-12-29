# WebRunner 患者 + AI 导诊性能测试脚本

本目录是本组（患者相关 + T4-1 AI 导诊）使用的 WebRunner Python 脚本和运行说明。

## 1. 脚本清单

| 脚本 | 压测对象 | WebRunner 场景 | 说明 |
| --- | --- | --- | --- |
| `patient_read_path.py` | 患者读链路 | 阶梯 10 → 30 → 50 VU，每阶 30 秒 | 认证鉴权、患者信息、患者档案、科室热读、排班热读；五接口等权 |
| `triage_chat.py` | T4-1 AI 导诊 | 阶梯 2 → 5 → 10 VU，每阶 30 秒 | 只压首轮 `POST /api/ai/agent/triage/chat`；真实 `SPRING_AI` 模型 |

两个脚本均使用 WebRunner 的标准结构：

- `测试负载`（`WebLoadMachine`）：本机单负载节点；
- `测试场景`（`WebScenario`）：阶梯负载；
- `服务等级协议`（`WebSLA`）：当前仅作为结构保留，未启用强制 SLA 中断；
- `SerialTransaction` / `BrowserAction`：每个接口一个事务，Action 中按权重混合；
- `WebrunnerUser`（`CFastHttpUser`）：虚拟用户、检查点和 Token 加载。

## 2. 前置条件

1. 后端完整栈已启动，`http://127.0.0.1:8080/actuator/health` 返回 200。
2. 已获取患者演示账号 `patient_demo` 的一次性 `accessToken`。登录受图形验证码保护，建议人工登录一次后把 Token 写入：

   ```text
   scripts/perf/webrunner/patient-token.txt
   ```

   Token 文件已在 `.gitignore` 中忽略，**不要提交到仓库**。也可以用环境变量覆盖：

   - `CLOUDCLINIC_ACCESS_TOKEN`：直接指定 Token；
   - `CLOUDCLINIC_TOKEN_FILE`：指定 Token 文件；
   - `CLOUDCLINIC_BASE_URL`：被测网关地址（默认 `http://127.0.0.1:8080`）。
3. WebRunner 管理界面可访问，例如运行 `D:\webrunner\webmanager.bat` 后打开 `http://127.0.0.1:50000`。
4. 当前授权限制为 `max_user=50`、`max_node=1`（在 WebRunner「测试历史/看板」的 licence 数据中可见）。不要用本机试用授权去配置 100 虚拟用户。

## 3. 在 WebRunner 中运行

1. 打开 WebRunner →「测试引擎」→「创建测试任务」。
2. 输入任务名（只能包含字母/数字/下划线/中横线/汉字，不能有空格），例如 `CC_PatientReadPerf`。
3. 上传对应 `.py` 脚本。脚本的 `测试负载` 和 `测试场景` 会被 WebRunner 解析：
   - 患者脚本应解析为 `Stage` 场景和 `10/30/50` 三个阶梯；
   - AI 脚本应解析为 `Stage` 场景和 `2/5/10` 三个阶梯。
4. 下一步确认负载/场景，然后点击「开始测试」。
5. 在「测试历史」或 Dashboard 查看失败数、TPS、响应时间和用户数曲线。

> WebRunner 的历史记录保存在 `D:\webrunner\filestorage\history\<任务名>\<记录ID>\`。
> 本轮运行使用的任务：`CC_PatientReadPerf`、`CC_AITriagePerf`。

## 4. 检查点

- 通用：HTTP 200、业务 `$.code=SUCCESS`；
- 患者脚本额外检查：`$.data.activeRole=PATIENT`；
- AI 脚本额外检查：`$.data.scenario=TRIAGE_AGENT`、`$.data.stage=TRIAGE_CHAT`。

检查点失败会在 WebRunner 统计中体现为事务/请求失败。本轮两个任务均为 0 失败、0 错误。

## 5. 本轮实测结果（2026-12-26）

| 任务 | 场景 | 请求/事务 | 失败 | 整体 TPS | 峰值阶梯 TPS |
| --- | --- | ---: | ---: | ---: | ---: |
| `CC_PatientReadPerf` | 10/30/50 VU，每阶 30 秒 | 38,211 | 0 | 408.00 | 522.83（50 VU） |
| `CC_AITriagePerf` | 2/5/10 VU，每阶 30 秒 | 289 | 0 | 3.11 | 6.13（10 VU） |

患者读链路接口级 P95 为 89—105 ms、P99 为 162—200 ms；AI 导诊 P95 为 3,637 ms、P99 为 3,993 ms（真实模型模式）。完整结果、截图和限制见：

- [`docs/deliverables/T10-患者与AI导诊-性能测试报告.md`](../../../docs/deliverables/T10-患者与AI导诊-性能测试报告.md)
- [`docs/deliverables/evidence/webrunner-performance-summary-20261226.json`](../../../docs/deliverables/evidence/webrunner-performance-summary-20261226.json)

## 6. 已知限制与后续

- **100 VU 未执行**：本机 WebRunner 授权 `max_user=50`；需要升级授权后才能覆盖原计划的 100 并发。
- **AI 真实模型时延**：本轮 `SPRING_AI` 的真实 DeepSeek 调用会受外部模型服务影响；要做纯内部时延基线，请在 `DEGRADED` 模式另跑一组并分开标注。
- **Token 有效期**：accessToken 有效期约 30 分钟，应现取现用；脚本未在负载循环里刷新 Token。
- **只覆盖首轮 AI 对话**：`triage/confirm` 会消费一次性令牌，不属于本压测场景，功能测试已单独验证。
- **单机短时**：单负载节点、本机回环、阶梯各 30 秒；生产前还需长稳、跨节点、资源监控和带思考时间的真实业务混合。
