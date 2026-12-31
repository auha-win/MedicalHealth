package com.neusoft.cloudclinic.ai.agent;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.neusoft.cloudclinic.ai.agent.AiAgentResponse.PendingActionView;
import com.neusoft.cloudclinic.ai.application.AiPendingActionService;
import com.neusoft.cloudclinic.ai.application.AiPendingActionService.ClaimedPendingAction;
import com.neusoft.cloudclinic.ai.application.AiPendingActionService.IssuedPendingAction;
import com.neusoft.cloudclinic.ai.application.KnowledgeApplicationService;
import com.neusoft.cloudclinic.ai.client.AiCatalogClient;
import com.neusoft.cloudclinic.ai.client.AiPatientClient;
import com.neusoft.cloudclinic.ai.client.AiRegistrationClient;
import com.neusoft.cloudclinic.ai.client.LangChainSidecarClient;
import com.neusoft.cloudclinic.ai.client.LangChainTriageResult;
import com.neusoft.cloudclinic.ai.domain.AiCallMode;
import com.neusoft.cloudclinic.ai.domain.AiCallStatus;
import com.neusoft.cloudclinic.ai.domain.AiInteractionRecord;
import com.neusoft.cloudclinic.ai.domain.AiPendingAction;
import com.neusoft.cloudclinic.ai.domain.AiPendingActionStatus;
import com.neusoft.cloudclinic.ai.domain.AiPendingActionType;
import com.neusoft.cloudclinic.ai.domain.AiScenario;
import com.neusoft.cloudclinic.ai.domain.PromptTemplateDefinition;
import com.neusoft.cloudclinic.ai.dto.RagQueryResponse;
import com.neusoft.cloudclinic.ai.dto.TriageChatRequest;
import com.neusoft.cloudclinic.ai.dto.TriageConfirmRequest;
import com.neusoft.cloudclinic.ai.model.AiModelRequest;
import com.neusoft.cloudclinic.ai.model.AiModelResult;
import com.neusoft.cloudclinic.ai.repository.AiPendingActionRepository;
import com.neusoft.cloudclinic.ai.tool.ToolExecutionContext;
import com.neusoft.cloudclinic.common.api.ErrorCode;
import com.neusoft.cloudclinic.common.exception.BusinessException;
import com.neusoft.cloudclinic.common.security.CurrentUserInfo;
import com.neusoft.cloudclinic.common.security.InternalActorEnvelope;
import com.neusoft.cloudclinic.common.security.ServiceTokenProvider;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.LocalDate;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.Comparator;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;
import java.util.regex.Pattern;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.ai.chat.model.ToolContext;
import org.springframework.ai.tool.ToolCallback;
import org.springframework.stereotype.Service;

/**
 * T4-1 AI triage agent.
 *
 * <p>Two strictly separated phases:</p>
 * <ol>
 *   <li>{@link #chat} runs the read-only tool round ({@code listDepartments},
 *       {@code listAvailableDoctorSchedules}) through real Spring AI tool calling. Only
 *       {@code PATIENT} actors and {@code ADMIN} actors with an already verified
 *       {@code targetPatientId} persist a pre-consultation turn and may issue a
 *       {@code CREATE_REGISTRATION} pending action; every other staff role stays stateless and
 *       read-only.</li>
 *   <li>{@link #confirm} consumes the one-time confirmation token, fences the pending action with
 *       {@code PENDING -> EXECUTING -> CONSUMED} and exposes exactly one controlled write tool
 *       ({@code createRegistration}) that reads the server-side signed payload snapshot. The
 *       registration idempotency key is derived as {@code agent:{pendingActionId}:reg}.</li>
 * </ol>
 */
@Service
public class TriageAgentService {

    private static final Logger log = LoggerFactory.getLogger(TriageAgentService.class);

    public static final String STAGE_TRIAGE_CHAT = "TRIAGE_CHAT";
    public static final String STAGE_TRIAGE_CONFIRMED = "TRIAGE_CONFIRMED";

    public static final String TOOL_LIST_DEPARTMENTS = "listDepartments";
    public static final String TOOL_LIST_SCHEDULES = "listAvailableDoctorSchedules";
    public static final String TOOL_CREATE_REGISTRATION = "createRegistration";

    /** Orchestration marker written when the LangGraph sidecar contributed to the turn. */
    public static final String ORCHESTRATION_ENGINE_LANGGRAPH_SIDECAR = "SPRING_AI+LANGGRAPH_SIDECAR";

    private static final AiScenario SCENARIO = AiScenario.TRIAGE_AGENT;
    private static final Set<String> CHAT_ROLES = Set.of(
            "PATIENT", "DOCTOR", "NURSE", "REGISTRATION_CLERK", "ADMIN");
    private static final Set<String> CONFIRM_ROLES = Set.of("PATIENT", "ADMIN");
    private static final String SCHEDULE_INPUT_SCHEMA = "{\"type\":\"object\",\"properties\":{"
            + "\"departmentId\":{\"type\":\"integer\",\"description\":\"科室ID\"},"
            + "\"doctorProfileId\":{\"type\":\"integer\",\"description\":\"医生档案ID\"},"
            + "\"startDate\":{\"type\":\"string\",\"description\":\"开始日期 yyyy-MM-dd\"},"
            + "\"endDate\":{\"type\":\"string\",\"description\":\"结束日期 yyyy-MM-dd\"}"
            + "}}";
    private static final int MAX_RAG_KEYWORD_LENGTH = 1000;
    private static final int MAX_CHIEF_COMPLAINT_LENGTH = 255;
    private static final int MAX_IDEMPOTENCY_KEY_LENGTH = 128;
    private static final int MAX_FAILURE_LENGTH = 240;
    private static final String BUSINESS_TYPE_PRE_CONSULTATION = "PRE_CONSULTATION";
    /** Upper bounds for the replayed transcript so a long session never floods the prompt. */
    private static final int MAX_HISTORY_MESSAGES = 12;
    private static final int MAX_HISTORY_MESSAGE_CHARS = 1200;
    /**
     * Placeholder values a model uses for a field it believes was not provided. They must never
     * overwrite a fact that an earlier turn already established.
     */
    private static final Set<String> MISSING_VALUE_MARKERS = Set.of("尚未提供", "未提供", "未知", "未提及",
            "未说明", "不明确", "未提及相关情况", "null", "N/A");
    private static final String MULTI_TURN_HISTORY_INSTRUCTION = "conversationHistory 为本次问诊此前所有轮次的完整对话，"
            + "knownExtractedInfo 为此前轮次已从患者处提取出的关键信息。患者常用口语、方言、错别字、省略句或只描述感受"
            + "（如“拉稀”“嗓子冒烟”“胸口闷得慌”“娃烧到 38 度 5”），请结合上下文与医学常识理解其真实含义，先复述确认理解，"
            + "不要因为表述不标准而回答“无法理解”或反复追问同一件事。请将本轮 userMessage 与上述历史合并理解并累计提取，"
            + "不得把患者此前已经说明的主诉、持续时间、伴随症状、既往史、过敏史、用药和接触史标记为“尚未提供”或要求重复提供；"
            + "患者本轮仅补充部分信息时，只更新新增字段，reply 应先确认本轮补充内容，再保留此前已知结论继续给出建议。";

    /**
     * Tool-calling rounds receive no JSON schema from the generic adapter prompt, which made the
     * model answer in free text: recommended departments, follow-up questions and extracted facts
     * were all dropped by the parser. This contract binds the final answer to the fields the
     * triage backend actually reads.
     */
    static final String RESPONSE_CONTRACT = """
            {
              "reply": "给患者的简洁中文回复；推荐科室时必须写出科室名称与理由",
              "stage": "COLLECTING | RECOMMENDED",
              "extractedInfo": {
                "chiefComplaint": "主诉（主要不适与症状）",
                "duration": "症状持续时间",
                "accompanyingSymptoms": ["伴随症状，如低热 37.8℃"],
                "severity": "轻 | 中 | 重（可选）",
                "urgencyLevel": "LOW | MEDIUM | HIGH（可选）",
                "medicalHistory": "既往史",
                "allergyHistory": "过敏史",
                "medication": "用药情况"
              },
              "followUpQuestions": ["仅填写尚未获得且确实必要的问题，最多 2 个；信息足够或已推荐科室时返回 []"],
              "recommendedDepartments": [{"departmentName": "科室名称", "reason": "推荐理由"}],
              "selectedScheduleId": null
            }
            规则：
            1. 只能把 knownExtractedInfo 与 conversationHistory 中患者已经说过的内容当作已知事实；不得重复询问已提供信息，也不得对已知字段输出“尚未提供/未提供/未知”。
            2. 推荐科室前先调用 listDepartments 获取真实科室，departmentName 必须使用工具返回的科室名称；推荐后调用 listAvailableDoctorSchedules 查询该科室排班。
            3. 患者主诉（主要不适+症状）加上持续时间或任一项伴随症状，足以初步分诊时就必须在 recommendedDepartments 给出 1-2 个科室并结束追问，followUpQuestions 返回 []；不要为了凑齐所有字段连续追问。
            4. 确实无法判断科室时才追问，每轮最多 2 个问题，且不得重复此前 assistant 已问过的问题。
            5. reply 必须明确写出“建议就诊科室：XX”及理由，并提示可在下方选择出诊医生排班；挂号仍需患者确认。
            6. 不得虚构医生、排班或挂号结果。
            7. 患者可能用口语、方言、错别字、网络用语或省略句描述（如“拉稀”“咳得厉害”“胸口闷得慌”“娃烧到 38 度 5”“脑袋昏沉”“睡不着觉”）。请结合医学常识理解真实含义并规范化为标准症状写入 extractedInfo（如“拉稀”→ 腹泻、“胸口闷得慌”→ 胸闷、“娃”→ 儿童），不要因为用词不标准就判定“信息不足”或答非所问；实在有歧义时先用一句话确认理解（如“您说的‘胸口闷’是指喘不上气还是压着疼？”），同时仍给出可能的就诊方向。
            8. reply 是直接展示给患者的自然语言：不得出现“知识库依据摘要”“以上知识库（已命中）”“RAG_HIT”“Tool Calling”“工具调用”“JSON 字段”等内部术语，不得粘贴知识片段原文或整段复述知识库内容；知识库命中情况由系统单独记录，reply 只写患者看得懂的分诊建议与下一步操作。""";

    /**
     * Confirmation round contract: the registration itself must be performed by the model
     * invoking the controlled {@code createRegistration} tool (Spring AI Tool Calling), never by
     * answering with plain text alone.
     */
    static final String CONFIRM_RESPONSE_CONTRACT = """
            你正在执行患者已确认的挂号待办（actionType=CREATE_REGISTRATION）。
            本轮必须调用 createRegistration 工具完成挂号，不得在未调用该工具的情况下直接回复；
            工具返回成功后，仅返回 JSON：{"reply":"挂号结果说明（含挂号单号、状态与待缴费提示）"}。
            不得编造工具未返回的单号或结果。""";

    private static final String CONFIRM_RETRY_CONTRACT = CONFIRM_RESPONSE_CONTRACT + """

            重要：上一轮没有调用 createRegistration 工具，本轮必须调用该工具完成挂号后才能回复。""";

    /** 模型偶尔把“以上知识库依据摘要（已命中）”连同知识片段粘在回复末尾，患者看不懂。 */
    private static final Pattern INTERNAL_EVIDENCE_HEADING = Pattern.compile(
            "(?m)^\\s*(?:#{1,6}\\s*)?(?:\\*{0,2})?\\s*(?:以上)?(?:知识库|RAG)[^\\n]{0,24}(?:依据|参考|命中|摘要|片段)[^\\n]*$");

    /** Symptom expressions patients actually type mapped to the canonical hospital triage keyword. */
    private static final Map<String, String> SYMPTOM_ALIASES = Map.<String, String>ofEntries(
            // 发热类
            Map.entry("低热", "发热"), Map.entry("高热", "发热"), Map.entry("发烧", "发热"),
            Map.entry("发烫", "发热"), Map.entry("烧到", "发热"), Map.entry("体温高", "发热"),
            // 咳嗽 / 咳痰
            Map.entry("干咳", "咳嗽"), Map.entry("咳得", "咳嗽"), Map.entry("老咳", "咳嗽"),
            Map.entry("咳痰", "咳嗽"), Map.entry("有痰", "咳嗽"), Map.entry("痰多", "咳嗽"),
            // 咽喉 / 鼻 / 耳
            Map.entry("喉咙痛", "咽痛"), Map.entry("嗓子疼", "咽痛"), Map.entry("嗓子痛", "咽痛"),
            Map.entry("喉咙疼", "咽痛"), Map.entry("嗓子发炎", "咽痛"), Map.entry("嗓子哑", "咽痛"),
            Map.entry("流鼻涕", "鼻塞"), Map.entry("鼻涕", "鼻塞"), Map.entry("鼻子不通", "鼻塞"),
            Map.entry("鼻子堵", "鼻塞"), Map.entry("流涕", "鼻塞"),
            Map.entry("耳朵疼", "耳痛"), Map.entry("耳朵痛", "耳痛"), Map.entry("耳鸣", "耳痛"),
            Map.entry("流鼻血", "鼻出血"), Map.entry("鼻血", "鼻出血"),
            // 胸部
            Map.entry("胸口闷", "胸闷"), Map.entry("憋闷", "胸闷"), Map.entry("发闷", "胸闷"),
            Map.entry("憋气", "胸闷"), Map.entry("呼吸不畅", "胸闷"),
            Map.entry("喘不上气", "气短"), Map.entry("喘不过气", "气短"), Map.entry("喘气", "气短"),
            Map.entry("呼吸困难", "气短"), Map.entry("出不来气", "气短"), Map.entry("气不够用", "气短"),
            Map.entry("胸口疼", "胸痛"), Map.entry("胸口痛", "胸痛"), Map.entry("心口疼", "胸痛"),
            Map.entry("心口痛", "胸痛"), Map.entry("心口窝疼", "胸痛"),
            Map.entry("心慌", "心悸"), Map.entry("心跳快", "心悸"), Map.entry("心跳得厉害", "心悸"),
            Map.entry("心里发慌", "心悸"),
            // 腹部 / 消化
            Map.entry("拉肚子", "腹泻"), Map.entry("拉稀", "腹泻"), Map.entry("窜稀", "腹泻"),
            Map.entry("拉水", "腹泻"), Map.entry("稀便", "腹泻"), Map.entry("大便稀", "腹泻"),
            Map.entry("肚子疼", "腹痛"), Map.entry("肚子痛", "腹痛"), Map.entry("胃疼", "腹痛"),
            Map.entry("胃痛", "腹痛"), Map.entry("胃不舒服", "腹痛"), Map.entry("小腹疼", "腹痛"),
            Map.entry("烧心", "反酸"), Map.entry("泛酸", "反酸"), Map.entry("反胃", "反酸"),
            Map.entry("酸水", "反酸"), Map.entry("嗳气", "反酸"),
            Map.entry("想吐", "呕吐"), Map.entry("恶心", "呕吐"), Map.entry("吐了", "呕吐"),
            Map.entry("干呕", "呕吐"),
            // 头痛 / 头晕
            Map.entry("头疼", "头痛"), Map.entry("脑袋疼", "头痛"), Map.entry("脑袋痛", "头痛"),
            Map.entry("偏头痛", "头痛"), Map.entry("头胀", "头痛"),
            Map.entry("晕乎乎", "头晕"), Map.entry("天旋地转", "头晕"), Map.entry("犯晕", "头晕"),
            Map.entry("头昏", "头晕"), Map.entry("眩晕", "头晕"),
            // 皮肤
            Map.entry("疹子", "皮疹"), Map.entry("起疹", "皮疹"), Map.entry("红疹", "皮疹"),
            Map.entry("起疙瘩", "皮疹"),
            Map.entry("痒", "瘙痒"), Map.entry("发痒", "瘙痒"), Map.entry("痒痒", "瘙痒"),
            Map.entry("荨麻疹", "荨麻疹"), Map.entry("风团", "荨麻疹"));
    /** Markers telling that the patient describes a child; boosts paediatric department keywords. */
    private static final List<String> CHILD_MARKERS = List.of(
            "宝宝", "孩子", "小孩", "儿童", "娃", "儿子", "女儿", "小朋友", "婴儿", "幼儿");
    private static final List<String> CHILD_SYMPTOMS = List.of("发热", "咳嗽", "腹泻", "皮疹");
    private static final Pattern KEYWORD_SPLIT = Pattern.compile("[,，、;；\\s]+");
    private static final Pattern DURATION_PATTERN = Pattern.compile(
            "(\\d+|一|两|二|三|四|五|六|七|八|九|十|半|几|多)\\s*(天|日|周|星期|月|年|小时|分钟)"
                    + "|持续|起病|昨天|前天|昨晚|今天|刚开始|一直");
    private static final Pattern QUESTION_PUNCTUATION = Pattern.compile("[\\s？?。.!！,，、；;：“”\"'（）()]+");
    private static final int MAX_RECOMMENDED_DEPARTMENTS = 2;
    private static final int MAX_FOLLOW_UP_QUESTIONS = 2;

    private static final TypeReference<Map<String, Object>> MAP_TYPE = new TypeReference<>() {
    };

    private final AiCatalogClient catalogClient;
    private final AiPatientClient patientClient;
    private final AiRegistrationClient registrationClient;
    private final KnowledgeApplicationService knowledgeApplicationService;
    private final AgentToolFactory toolFactory;
    private final DegradedAgentToolOrchestrator toolOrchestrator;
    private final AiAgentRecordSupport recordSupport;
    private final AiPendingActionService pendingActionService;
    private final AiPendingActionRepository pendingActionRepository;
    private final ObjectMapper objectMapper;
    private final ObjectProvider<LangChainSidecarClient> langChainSidecarClientProvider;

    public TriageAgentService(AiCatalogClient catalogClient, AiPatientClient patientClient,
            AiRegistrationClient registrationClient, KnowledgeApplicationService knowledgeApplicationService,
            AgentToolFactory toolFactory, DegradedAgentToolOrchestrator toolOrchestrator,
            AiAgentRecordSupport recordSupport, AiPendingActionService pendingActionService,
            AiPendingActionRepository pendingActionRepository, ObjectMapper objectMapper,
            ObjectProvider<LangChainSidecarClient> langChainSidecarClientProvider) {
        this.catalogClient = catalogClient;
        this.patientClient = patientClient;
        this.registrationClient = registrationClient;
        this.knowledgeApplicationService = knowledgeApplicationService;
        this.toolFactory = toolFactory;
        this.toolOrchestrator = toolOrchestrator;
        this.recordSupport = recordSupport;
        this.pendingActionService = pendingActionService;
        this.pendingActionRepository = pendingActionRepository;
        this.objectMapper = objectMapper;
        this.langChainSidecarClientProvider = langChainSidecarClientProvider;
    }

    // ------------------------------------------------------------------ chat

    public AiAgentResponse chat(CurrentUserInfo currentUser, TriageChatRequest request, String traceId) {
        if (request == null) {
            throw new BusinessException(ErrorCode.VALIDATION_FAILED, "triage chat request is required");
        }
        if (isBlank(request.message())) {
            throw new BusinessException(ErrorCode.VALIDATION_FAILED, "message is required");
        }
        TriageScope scope = resolveChatScope(currentUser, request);
        String effectiveTraceId = ServiceTokenProvider.resolveTraceId(traceId);
        PromptTemplateDefinition template = recordSupport.requireActiveTemplate(SCENARIO);
        RagQueryResponse rag = knowledgeApplicationService.query(SCENARIO, ragKeyword(request), 3);
        Map<String, Object> ragContext = ragContext(rag);

        ToolExecutionContext executionContext = new ToolExecutionContext(currentUser, effectiveTraceId,
                "agent:triage:chat:" + UUID.randomUUID(), null);
        TriageToolState toolState = new TriageToolState();
        List<ToolCallback> toolCallbacks = readOnlyTools(toolState, effectiveTraceId);
        ConversationContext conversationContext = loadConversationContext(currentUser, scope, request,
                effectiveTraceId);

        AiModelRequest modelRequest = new AiModelRequest(SCENARIO, template.getTemplateBody(),
                template.getTemplateVersion(), chatModelInput(request, conversationContext), ragContext,
                RESPONSE_CONTRACT);
        List<DegradedAgentToolOrchestrator.ToolInvocation> degradedPlan = List.of(
                new DegradedAgentToolOrchestrator.ToolInvocation(TOOL_LIST_DEPARTMENTS, Map.of()),
                new DegradedAgentToolOrchestrator.ToolInvocation(TOOL_LIST_SCHEDULES, Map.of()));
        AiModelResult modelResult = toolOrchestrator.generateWithTools(modelRequest, toolCallbacks, executionContext,
                degradedPlan);

        Map<String, Object> extractedInfo = extractInfo(modelResult.result(), request,
                conversationContext.extractedInfo());
        ensureDepartments(toolCallbacks, toolState, executionContext);
        String evidenceText = triageEvidenceText(request, conversationContext, extractedInfo);
        List<Map<String, Object>> recommendedDepartments = recommendedDepartments(modelResult.result(),
                toolState.departments.get(), evidenceText);
        recommendedDepartments = enrichDepartmentIds(recommendedDepartments, toolState.departments.get());
        List<String> followUpQuestions = followUpQuestions(modelResult.result(), recommendedDepartments,
                conversationContext, request, evidenceText);
        ensureSchedules(toolCallbacks, toolState, executionContext, request, recommendedDepartments);
        List<Map<String, Object>> availableSchedules = scheduleViews(toolState.schedules.get(),
                recommendedDepartments);
        AiCatalogClient.AvailableSchedule selectedSchedule = resolveSelectedSchedule(modelResult.result(),
                request, toolState.schedules.get());

        String reply = chatReply(modelResult, recommendedDepartments, availableSchedules);
        Map<String, Object> structuredData = new LinkedHashMap<>();
        structuredData.put("extractedInfo", extractedInfo);
        structuredData.put("followUpQuestions", followUpQuestions);
        structuredData.put("recommendedDepartments", recommendedDepartments);
        structuredData.put("availableSchedules", availableSchedules);
        structuredData.put("ragHit", rag.hit());
        structuredData.put("degraded", modelResult.mode() == AiCallMode.DEGRADED);
        if (!toolState.warnings.isEmpty()) {
            structuredData.put("toolWarnings", List.copyOf(toolState.warnings));
        }
        applyLangGraphSidecar(structuredData, request, effectiveTraceId);

        AiAgentRecordSupport.AiAgentRecordDraft initialDraft = chatDraft(currentUser, scope, request, template,
                modelResult, structuredData, rag, executionContext, request.sessionId(), null);
        AiInteractionRecord record = recordSupport.createRecord(initialDraft);

        PendingActionView pendingActionView = null;
        Long sessionId = request.sessionId();
        String pendingActionId = null;
        try {
            if (scope.writeAllowed()) {
                AiPatientClient.AiAgentTurn turn = patientClient.recordAiAgentTurn(
                        aiTurnRequest(currentUser, scope, request, reply, template, record, rag,
                                recommendedDepartments, selectedSchedule, extractedInfo, modelResult.mode()),
                        aiTurnIdempotencyKey(record), effectiveTraceId);
                sessionId = turn == null ? sessionId : turn.sessionId();
                if (turn != null) {
                    applySession(structuredData, turn);
                }
                if (selectedSchedule != null || request.selectedScheduleId() != null) {
                    Map<String, Object> payload = registrationPayload(request.selectedScheduleId(),
                            selectedSchedule, sessionId);
                    Long doctorStaffId = selectedSchedule == null ? null : selectedSchedule.staffId();
                    IssuedPendingAction issued = pendingActionService.createPendingAction(currentUser,
                            AiPendingActionType.CREATE_REGISTRATION, null, scope.patientId(), null, doctorStaffId,
                            payload);
                    pendingActionId = issued.pendingActionId();
                    String payloadSummary = summarizeRegistrationPayload(payload);
                    pendingActionView = new PendingActionView(issued.pendingActionId(),
                            issued.confirmationToken(), AiPendingActionType.CREATE_REGISTRATION,
                            issued.expiresAt(), payloadSummary);
                    structuredData.put("pendingActionId", issued.pendingActionId());
                    structuredData.put("pendingActionType", AiPendingActionType.CREATE_REGISTRATION.name());
                    structuredData.put("pendingActionExpiresAt", issued.expiresAt().toString());
                    structuredData.put("pendingActionPayloadSummary", payloadSummary);
                    // 患者端确认卡的结构化数据源：科室/医生/就诊日期/时段/挂号费，不再展示内部字段串
                    structuredData.put("pendingRegistration", registrationConfirmView(payload));
                }
            }
            recordSupport.updateRecord(record, chatDraft(currentUser, scope, request, template, modelResult,
                    structuredData, rag, executionContext, sessionId, pendingActionId));
        } catch (RuntimeException ex) {
            try {
                markRecordFailed(record, chatDraft(currentUser, scope, request, template, modelResult,
                        structuredData, rag, executionContext, sessionId, pendingActionId), ex);
            } catch (RuntimeException recordFailure) {
                log.warn("Failed to mark AI triage record as failed recordId={} reason={}", record.getId(),
                        sanitize(recordFailure));
            }
            throw ex;
        }

        log.info("AI triage chat completed recordId={} recordNo={} role={} writeAllowed={} toolCalls={} mode={}",
                record.getId(), record.getRecordNo(), currentUser.getActiveRole(), scope.writeAllowed(),
                executionContext.getTraces().size(), modelResult.mode());
        return new AiAgentResponse(record.getId(), SCENARIO, STAGE_TRIAGE_CHAT, reply, structuredData,
                pendingActionView, executionContext.getTraces(), rag.hits(), modelResult.mode());
    }

    // ------------------------------------------- optional LangGraph sidecar

    /**
     * Enriches the chat turn with the optional Phase 2 LangGraph sidecar.
     *
     * <p>The sidecar is pure enrichment, never a dependency: the {@link ObjectProvider} resolves to
     * {@code null} when the client bean is absent, {@link LangChainSidecarClient} already folds
     * provider failures and an open breaker into {@link Optional#empty()}, and the guard below keeps
     * even an unexpected runtime failure from breaking the primary Spring AI triage answer.</p>
     */
    private void applyLangGraphSidecar(Map<String, Object> structuredData, TriageChatRequest request,
            String traceId) {
        LangChainSidecarClient sidecarClient = langChainSidecarClientProvider.getIfAvailable();
        if (sidecarClient == null) {
            return;
        }
        try {
            Optional<LangChainTriageResult> sidecarResult = sidecarClient.triageGraph(request, traceId);
            if (sidecarResult.isEmpty()) {
                return;
            }
            LangChainTriageResult triage = sidecarResult.get();
            structuredData.put("langGraphTrace", triage.graphTrace());
            structuredData.put("langGraphRiskFlags", triage.riskFlags());
            structuredData.put("orchestrationEngine", ORCHESTRATION_ENGINE_LANGGRAPH_SIDECAR);
        } catch (RuntimeException ex) {
            log.warn("LangGraph sidecar orchestration skipped traceId={} reason={}",
                    ServiceTokenProvider.resolveTraceId(traceId), sanitize(ex));
        }
    }

    // --------------------------------------------------------------- confirm

    public AiAgentResponse confirm(CurrentUserInfo currentUser, TriageConfirmRequest request,
            String idempotencyKey, String traceId) {
        requireAuthenticated(currentUser);
        String effectiveIdempotencyKey = requireIdempotencyKey(idempotencyKey);
        String role = currentUser.getActiveRole();
        if (!CONFIRM_ROLES.contains(role)) {
            throw new BusinessException(ErrorCode.FORBIDDEN,
                    "role " + role + " cannot confirm AI triage registration");
        }
        if (request == null || isBlank(request.pendingActionId()) || isBlank(request.confirmationToken())) {
            throw new BusinessException(ErrorCode.VALIDATION_FAILED,
                    "pendingActionId and confirmationToken are required");
        }
        AiPendingAction pendingAction = pendingActionRepository
                .findByPendingActionId(request.pendingActionId().trim())
                .orElseThrow(() -> new BusinessException(ErrorCode.NOT_FOUND, "pending action not found"));
        requirePendingActionOwner(currentUser, pendingAction);

        ClaimedPendingAction claim = pendingActionService.claimForExecution(pendingAction.getPendingActionId(),
                request.confirmationToken().trim());
        String payloadJson = claim.normalizedPayloadJson();
        if (!sha256Hex(payloadJson).equals(claim.payloadSha256())) {
            pendingActionService.failExecution(claim.pendingActionId(), claim.attemptId(),
                    recordSupport.write(Map.of("code", "PAYLOAD_SIGNATURE_MISMATCH")));
            throw new BusinessException(ErrorCode.FORBIDDEN, "pending action payload signature mismatch");
        }
        Map<String, Object> payload = readMap(payloadJson);
        Long scheduleId = optionalLong(payload.get("scheduleId"));
        if (scheduleId == null) {
            pendingActionService.failExecution(claim.pendingActionId(), claim.attemptId(),
                    recordSupport.write(Map.of("code", "PAYLOAD_SCHEDULE_MISSING")));
            throw new BusinessException(ErrorCode.VALIDATION_FAILED,
                    "pending action payload is missing scheduleId");
        }
        Long preConsultationSessionId = optionalLong(payload.get("preConsultationSessionId"));

        PromptTemplateDefinition template = recordSupport.requireActiveTemplate(SCENARIO);
        String effectiveTraceId = ServiceTokenProvider.resolveTraceId(traceId);
        ToolExecutionContext executionContext = new ToolExecutionContext(currentUser, effectiveTraceId,
                effectiveIdempotencyKey, claim.pendingActionId());
        AtomicReference<AiRegistrationClient.AiRegistration> registrationRef = new AtomicReference<>();
        List<ToolCallback> writeTools = List.of(createRegistrationTool(claim, scheduleId,
                preConsultationSessionId, registrationRef, effectiveTraceId));

        Map<String, Object> modelInput = new LinkedHashMap<>();
        modelInput.put("pendingActionId", claim.pendingActionId());
        modelInput.put("actionType", claim.actionType().name());
        modelInput.put("scheduleId", scheduleId);
        putIfPresent(modelInput, "preConsultationSessionId", preConsultationSessionId);
        modelInput.put("userIntent", "CONFIRM_REGISTRATION");
        AiModelRequest modelRequest = new AiModelRequest(SCENARIO, template.getTemplateBody(),
                template.getTemplateVersion(), modelInput, confirmationRagContext(),
                CONFIRM_RESPONSE_CONTRACT);

        AiAgentRecordSupport.AiAgentRecordDraft draft = null;
        try {
            List<DegradedAgentToolOrchestrator.ToolInvocation> writePlan = List.of(
                    new DegradedAgentToolOrchestrator.ToolInvocation(TOOL_CREATE_REGISTRATION, Map.of()));
            AiModelResult modelResult = toolOrchestrator.generateWithTools(modelRequest, writeTools,
                    executionContext, writePlan);
            if (registrationRef.get() == null) {
                // The model answered in text without issuing the tool call: re-issue the round with
                // an explicit instruction so the registration is still completed by a model tool call.
                log.warn("AI triage confirm round skipped tool {} on first attempt, retrying once pendingActionId={}",
                        TOOL_CREATE_REGISTRATION, claim.pendingActionId());
                AiModelRequest retryRequest = new AiModelRequest(SCENARIO, template.getTemplateBody(),
                        template.getTemplateVersion(), modelInput, confirmationRagContext(),
                        CONFIRM_RETRY_CONTRACT);
                modelResult = toolOrchestrator.generateWithTools(retryRequest, writeTools,
                        executionContext, writePlan);
            }
            boolean deterministicFallback = false;
            if (registrationRef.get() == null) {
                // Both model rounds finished without invoking the controlled write tool; the
                // confirmation must still be executed exactly once through the same audited tool,
                // and the fallback is recorded so auditors can tell it apart from a model tool call.
                deterministicFallback = true;
                invokeToolRequired(writeTools, TOOL_CREATE_REGISTRATION, executionContext);
            }
            AiRegistrationClient.AiRegistration registration = registrationRef.get();
            if (registration == null) {
                throw new BusinessException(ErrorCode.DOWNSTREAM_UNAVAILABLE,
                        "createRegistration tool returned no registration");
            }
            Map<String, Object> structuredData = registrationResult(registration, claim, scheduleId,
                    preConsultationSessionId);
            String reply = confirmReply(modelResult, registration);
            Map<String, Object> recordResult = new LinkedHashMap<>(structuredData);
            recordResult.put("reply", reply);
            draft = confirmDraft(claim, template, modelResult, modelInput, recordResult, executionContext,
                    deterministicFallback);
            boolean finalized = pendingActionService.completeExecution(claim.pendingActionId(),
                    claim.attemptId(), recordSupport.write(recordResult));
            if (!finalized) {
                throw new BusinessException(ErrorCode.STATE_CONFLICT,
                        "pending action was finalized by another execution attempt");
            }
            AiInteractionRecord record = recordSupport.createRecord(draft);
            log.info("AI triage registration confirmed recordId={} recordNo={} pendingActionId={} registrationId={} "
                            + "registrationNo={} mode={}", record.getId(), record.getRecordNo(),
                    claim.pendingActionId(), registration.registrationId(), registration.registrationNo(),
                    modelResult.mode());
            return new AiAgentResponse(record.getId(), SCENARIO, STAGE_TRIAGE_CONFIRMED, reply, structuredData,
                    null, executionContext.getTraces(), List.of(), modelResult.mode());
        } catch (RuntimeException ex) {
            pendingActionService.failExecution(claim.pendingActionId(), claim.attemptId(),
                    recordSupport.write(Map.of("failureReason", sanitize(ex))));
            if (draft != null) {
                try {
                    Map<String, Object> metadata = new LinkedHashMap<>(draft.metadata());
                    metadata.put("failureReason", sanitize(ex));
                    recordSupport.createRecord(new AiAgentRecordSupport.AiAgentRecordDraft(draft.scenario(),
                            draft.businessType(), draft.businessId(), draft.patientId(), draft.operatorStaffId(),
                            draft.promptVersion(), draft.mode(), AiCallStatus.FAILED, draft.inputSnapshot(),
                            draft.result(), draft.warnings(), metadata, draft.toolCalls(),
                            draft.pendingActionId(), draft.clinicalRuleCode(), draft.ragHit(),
                            draft.ragSummary()));
                } catch (RuntimeException recordFailure) {
                    log.warn("Failed to persist failed AI confirmation record pendingActionId={} reason={}",
                            claim.pendingActionId(), sanitize(recordFailure));
                }
            }
            throw ex instanceof BusinessException businessException ? businessException
                    : new BusinessException(ErrorCode.DOWNSTREAM_UNAVAILABLE,
                            "AI registration confirmation failed: " + sanitize(ex));
        }
    }

    // --------------------------------------------------------------- tooling

    private List<ToolCallback> readOnlyTools(TriageToolState toolState, String effectiveTraceId) {
        return List.of(
                toolFactory.functionalTool(TOOL_LIST_DEPARTMENTS,
                        "列表返回当前可挂号的科室（真实 catalog-service 数据），用于导诊推荐。",
                        AgentToolFactory.EMPTY_OBJECT_SCHEMA,
                        (arguments, context) -> {
                            List<AiCatalogClient.Department> departments = catalogClient.listDepartments(
                                    traceIdOf(context, effectiveTraceId));
                            toolState.departments.set(departments == null ? List.of() : departments);
                            Map<String, Object> result = new LinkedHashMap<>();
                            result.put("count", toolState.departments.get().size());
                            result.put("departments", toolState.departments.get());
                            return toolFactory.toJson(result);
                        }),
                toolFactory.functionalTool(TOOL_LIST_SCHEDULES,
                        "查询指定科室或医生的真实可挂号出诊排班（真实 catalog-service 数据）。",
                        SCHEDULE_INPUT_SCHEMA,
                        (arguments, context) -> {
                            Long departmentId = optionalLong(arguments.get("departmentId"));
                            Long doctorProfileId = optionalLong(arguments.get("doctorProfileId"));
                            LocalDate startDate = dateArgument(arguments.get("startDate"));
                            LocalDate endDate = dateArgument(arguments.get("endDate"));
                            List<AiCatalogClient.AvailableSchedule> schedules =
                                    catalogClient.findAvailableSchedules(departmentId, doctorProfileId, startDate,
                                            endDate, traceIdOf(context, effectiveTraceId));
                            toolState.schedules.set(schedules == null ? List.of() : schedules);
                            toolState.schedulesDepartmentId.set(departmentId);
                            Map<String, Object> result = new LinkedHashMap<>();
                            result.put("count", toolState.schedules.get().size());
                            result.put("departmentId", departmentId);
                            result.put("schedules", toolState.schedules.get());
                            return toolFactory.toJson(result);
                        }));
    }

    private ToolCallback createRegistrationTool(ClaimedPendingAction claim, Long scheduleId,
            Long preConsultationSessionId, AtomicReference<AiRegistrationClient.AiRegistration> registrationRef,
            String effectiveTraceId) {
        // Only this single controlled write tool is exposed to the confirmation round. Its
        // arguments are ignored on purpose: the schedule and the patient come exclusively from the
        // server-side signed pending action snapshot.
        return toolFactory.functionalTool(TOOL_CREATE_REGISTRATION,
                "使用服务端已验签的待确认动作快照创建挂号，无需也不接受参数覆盖。",
                AgentToolFactory.EMPTY_OBJECT_SCHEMA,
                (arguments, context) -> {
                    AiRegistrationClient.AiRegistration existing = registrationRef.get();
                    if (existing != null) {
                        return toolFactory.toJson(existing);
                    }
                    AiRegistrationClient.AiRegistration registration = registrationClient.createRegistration(
                            new AiRegistrationClient.AiCreateRegistrationRequest(actorFromClaim(claim), scheduleId,
                                    preConsultationSessionId),
                            "agent:" + claim.pendingActionId() + ":reg",
                            traceIdOf(context, effectiveTraceId));
                    registrationRef.set(registration);
                    return toolFactory.toJson(registration);
                });
    }

    private void ensureDepartments(List<ToolCallback> tools, TriageToolState toolState,
            ToolExecutionContext executionContext) {
        if (!toolState.departments.get().isEmpty()) {
            return;
        }
        if (!invokeTool(tools, TOOL_LIST_DEPARTMENTS, Map.of(), executionContext)) {
            toolState.warnings.add(TOOL_LIST_DEPARTMENTS + " unavailable during triage recommendation");
        }
    }

    private void ensureSchedules(List<ToolCallback> tools, TriageToolState toolState,
            ToolExecutionContext executionContext, TriageChatRequest request,
            List<Map<String, Object>> recommendedDepartments) {
        if (!toolState.schedules.get().isEmpty()) {
            return;
        }
        Long departmentId = request.departmentId() != null ? request.departmentId()
                : firstDepartmentId(recommendedDepartments);
        if (departmentId == null) {
            return;
        }
        Map<String, Object> arguments = Map.of("departmentId", departmentId);
        if (!invokeTool(tools, TOOL_LIST_SCHEDULES, arguments, executionContext)) {
            toolState.warnings.add(TOOL_LIST_SCHEDULES + " unavailable during triage recommendation");
        }
    }

    private boolean invokeTool(List<ToolCallback> tools, String toolName, Map<String, Object> arguments,
            ToolExecutionContext executionContext) {
        ToolCallback callback = findTool(tools, toolName);
        if (callback == null) {
            return false;
        }
        try {
            callback.call(toolFactory.toJson(arguments), new ToolContext(executionContext.asToolContextMap()));
            return true;
        } catch (RuntimeException ex) {
            log.warn("AI agent tool invocation failed tool={} reason={}", toolName, sanitize(ex));
            return false;
        }
    }

    private void invokeToolRequired(List<ToolCallback> tools, String toolName,
            ToolExecutionContext executionContext) {
        ToolCallback callback = findTool(tools, toolName);
        if (callback == null) {
            throw new BusinessException(ErrorCode.INTERNAL_ERROR,
                    "agent tool is not registered: " + toolName);
        }
        // Deliberately does not swallow failures so the pending action is marked FAILED and the
        // real downstream business error (state conflict, validation failure, ...) is preserved.
        callback.call(toolFactory.toJson(Map.of()), new ToolContext(executionContext.asToolContextMap()));
    }

    private ToolCallback findTool(List<ToolCallback> tools, String toolName) {
        for (ToolCallback callback : tools) {
            if (callback != null && callback.getToolDefinition() != null
                    && toolName.equals(callback.getToolDefinition().name())) {
                return callback;
            }
        }
        return null;
    }

    // ----------------------------------------------------------- scope/actors

    private TriageScope resolveChatScope(CurrentUserInfo currentUser, TriageChatRequest request) {
        requireAuthenticated(currentUser);
        String role = currentUser.getActiveRole();
        if (!CHAT_ROLES.contains(role)) {
            throw new BusinessException(ErrorCode.FORBIDDEN,
                    "role " + role + " cannot access the AI triage agent");
        }
        if ("PATIENT".equals(role)) {
            Long patientId = currentUser.getPatientId();
            if (patientId == null) {
                throw new BusinessException(ErrorCode.FORBIDDEN, "patient id is required");
            }
            if (request.targetPatientId() != null && !patientId.equals(request.targetPatientId())) {
                throw new BusinessException(ErrorCode.FORBIDDEN, "patient can only start triage for self");
            }
            return new TriageScope(patientId, true);
        }
        if ("ADMIN".equals(role) && request.targetPatientId() != null) {
            return new TriageScope(request.targetPatientId(), true);
        }
        return new TriageScope(request.targetPatientId(), false);
    }

    private void requirePendingActionOwner(CurrentUserInfo currentUser, AiPendingAction pendingAction) {
        String actorRole = pendingAction.getActorRole();
        if (actorRole == null || !CONFIRM_ROLES.contains(actorRole)) {
            throw new BusinessException(ErrorCode.FORBIDDEN,
                    "pending action actor role cannot confirm an AI registration");
        }
        if ("PATIENT".equals(actorRole)) {
            if (!"PATIENT".equals(currentUser.getActiveRole()) || currentUser.getPatientId() == null
                    || pendingAction.getActorPatientId() == null
                    || !currentUser.getPatientId().equals(pendingAction.getActorPatientId())) {
                throw new BusinessException(ErrorCode.FORBIDDEN,
                        "pending action belongs to another patient");
            }
            if (pendingAction.getActorAccountId() != null && currentUser.getAccountId() != null
                    && !currentUser.getAccountId().equals(pendingAction.getActorAccountId())) {
                throw new BusinessException(ErrorCode.FORBIDDEN,
                        "pending action was issued to another account");
            }
        } else {
            if (!"ADMIN".equals(currentUser.getActiveRole())) {
                throw new BusinessException(ErrorCode.FORBIDDEN,
                        "pending action was issued to an administrator");
            }
            if (currentUser.getAccountId() == null || pendingAction.getActorAccountId() == null
                    || !currentUser.getAccountId().equals(pendingAction.getActorAccountId())) {
                throw new BusinessException(ErrorCode.FORBIDDEN,
                        "pending action was issued to another administrator");
            }
        }
        if (pendingAction.getActionType() != AiPendingActionType.CREATE_REGISTRATION) {
            throw new BusinessException(ErrorCode.STATE_CONFLICT,
                    "pending action is not a registration confirmation");
        }
        if (pendingAction.getStatus() == AiPendingActionStatus.CONSUMED) {
            throw new BusinessException(ErrorCode.STATE_CONFLICT, "pending action already consumed");
        }
    }

    private InternalActorEnvelope actorEnvelope(CurrentUserInfo currentUser, TriageScope scope,
            Long targetDoctorStaffId) {
        return new InternalActorEnvelope(currentUser.getAccountId(), currentUser.getActiveRole(),
                currentUser.getStaffId(), currentUser.getPatientId(), scope.patientId(), targetDoctorStaffId,
                currentUser.getTenant());
    }

    private InternalActorEnvelope actorFromClaim(ClaimedPendingAction claim) {
        return new InternalActorEnvelope(claim.actorAccountId(), claim.actorRole(), claim.actorStaffId(),
                claim.actorPatientId(), claim.targetPatientId(), claim.actorTargetDoctorStaffId(),
                claim.tenantId());
    }

    // ------------------------------------------------------------- ai-turn

    private AiPatientClient.AiAgentTurnRequest aiTurnRequest(CurrentUserInfo currentUser, TriageScope scope,
            TriageChatRequest request, String reply, PromptTemplateDefinition template,
            AiInteractionRecord record, RagQueryResponse rag, List<Map<String, Object>> recommendedDepartments,
            AiCatalogClient.AvailableSchedule selectedSchedule, Map<String, Object> knownExtractedInfo,
            AiCallMode callMode) {
        // Follow-up turns usually carry only the supplementary message: keep the chief complaint
        // that was already established in an earlier turn instead of overwriting it with the reply.
        String chiefComplaint = firstNonBlank(request.chiefComplaint(),
                text(knownExtractedInfo == null ? null : knownExtractedInfo.get("chiefComplaint")),
                truncate(request.message(), MAX_CHIEF_COMPLAINT_LENGTH));
        String conversationSummary = "患者主诉：" + chiefComplaint + "；AI 导诊回复：" + reply;
        String triageSummary = triageSummary(recommendedDepartments);
        Map<String, Object> primaryDepartment = recommendedDepartments == null || recommendedDepartments.isEmpty()
                ? null : recommendedDepartments.get(0);
        Long recommendedDepartmentId = primaryDepartment == null ? null
                : optionalLong(primaryDepartment.get("departmentId"));
        String recommendedDepartmentName = primaryDepartment == null ? null
                : firstNonBlank(text(primaryDepartment.get("departmentName")), text(primaryDepartment.get("name")));
        String recommendationReason = primaryDepartment == null ? null
                : firstNonBlank(text(primaryDepartment.get("reason")), text(primaryDepartment.get("recommendReason")));
        String triageUrgency = normalizeUrgencyLevel(knownExtractedInfo == null ? null
                : knownExtractedInfo.get("urgencyLevel"));
        String aiCallStatus = callMode == AiCallMode.DEGRADED ? "DEGRADED" : "SUCCEEDED";
        return new AiPatientClient.AiAgentTurnRequest(
                actorEnvelope(currentUser, scope, selectedSchedule == null ? null : selectedSchedule.staffId()),
                request.sessionId(), chiefComplaint,
                firstNonBlank(request.symptomDescription(), request.message()), request.medicalHistory(),
                request.visitPurpose(), request.message(), reply, conversationSummary, triageSummary,
                template.getTemplateVersion(), String.valueOf(record.getId()), ragHitSummary(rag),
                recommendedDepartmentId, recommendedDepartmentName, recommendationReason, triageUrgency,
                aiCallStatus);
    }

    /** Maps the agent's extracted urgency wording (LOW/MEDIUM/HIGH or Chinese) to the portal enum. */
    private String normalizeUrgencyLevel(Object raw) {
        String value = text(raw).toUpperCase(Locale.ROOT);
        if (value.isEmpty()) {
            return null;
        }
        if (value.contains("EMERG") || value.contains("紧急") || value.contains("危急")
                || value.contains("危重")) {
            return "EMERGENCY";
        }
        if (value.contains("HIGH") || value.contains("高") || value.contains("重")) {
            return "HIGH";
        }
        if (value.contains("MEDIUM") || value.contains("中") || value.contains("一般")) {
            return "MEDIUM";
        }
        if (value.contains("LOW") || value.contains("低") || value.contains("轻")) {
            return "LOW";
        }
        return null;
    }

    private String aiTurnIdempotencyKey(AiInteractionRecord record) {
        return "agent:" + record.getRecordNo() + ":triage:turn";
    }

    private void applySession(Map<String, Object> structuredData, AiPatientClient.AiAgentTurn turn) {
        structuredData.put("preConsultationSessionId", turn.sessionId());
        structuredData.put("preConsultationSessionNo", turn.sessionNo());
        structuredData.put("preConsultationStatus", turn.status());
        if (!isBlank(turn.conversationSummary())) {
            structuredData.put("conversationSummary", turn.conversationSummary());
        }
    }

    private String triageSummary(List<Map<String, Object>> recommendedDepartments) {
        List<String> names = recommendedDepartments.stream()
                .map(department -> text(department.get("departmentName")))
                .filter(name -> !name.isBlank())
                .toList();
        if (names.isEmpty()) {
            return "AI 导诊未生成明确科室推荐，请结合主诉人工选择科室。";
        }
        return "AI 导诊推荐科室：" + String.join("、", names);
    }

    // ------------------------------------------------------- pending action

    private Map<String, Object> registrationPayload(Long requestedScheduleId,
            AiCatalogClient.AvailableSchedule selectedSchedule, Long preConsultationSessionId) {
        Map<String, Object> payload = new LinkedHashMap<>();
        Long scheduleId = requestedScheduleId != null ? requestedScheduleId
                : selectedSchedule == null ? null : selectedSchedule.scheduleId();
        putIfPresent(payload, "scheduleId", scheduleId);
        putIfPresent(payload, "preConsultationSessionId", preConsultationSessionId);
        if (selectedSchedule != null) {
            putIfPresent(payload, "departmentId", selectedSchedule.departmentId());
            putIfPresent(payload, "departmentName", selectedSchedule.departmentName());
            putIfPresent(payload, "doctorStaffId", selectedSchedule.staffId());
            putIfPresent(payload, "doctorName", selectedSchedule.doctorName());
            putIfPresent(payload, "scheduleDate",
                    selectedSchedule.scheduleDate() == null ? null : selectedSchedule.scheduleDate().toString());
            putIfPresent(payload, "timeSlot", selectedSchedule.timeSlot());
            putIfPresent(payload, "registrationFee", selectedSchedule.registrationFee());
        }
        return payload;
    }

    /**
     * 待确认挂号的摘要直接落到患者的确认卡上，因此用中文标签拼接，不暴露
     * {@code CREATE_REGISTRATION scheduleId=… timeSlot=MORNING} 这类内部字段名。
     */
    private String summarizeRegistrationPayload(Map<String, Object> payload) {
        List<String> parts = new ArrayList<>();
        appendTextPart(parts, payload.get("departmentName"));
        appendTextPart(parts, payload.get("doctorName"));
        String appointment = (textOf(payload.get("scheduleDate")) + " "
                + registrationTimeSlotLabel(payload.get("timeSlot"))).trim();
        if (!appointment.isEmpty()) {
            parts.add(appointment);
        }
        Object fee = payload.get("registrationFee");
        if (fee != null && !fee.toString().isBlank()) {
            parts.add("挂号费 ¥" + fee);
        }
        if (parts.isEmpty()) {
            return AiPendingActionType.CREATE_REGISTRATION.name();
        }
        return String.join(" · ", parts);
    }

    private void appendTextPart(List<String> parts, Object value) {
        String text = textOf(value);
        if (!text.isEmpty()) {
            parts.add(text);
        }
    }

    private String textOf(Object value) {
        return value == null ? "" : value.toString().trim();
    }

    private String registrationTimeSlotLabel(Object timeSlot) {
        String text = textOf(timeSlot);
        return switch (text.toUpperCase(Locale.ROOT)) {
            case "MORNING" -> "上午";
            case "AFTERNOON" -> "下午";
            case "EVENING" -> "夜间";
            default -> text;
        };
    }

    /** 患者端确认卡的结构化数据源：只给科室、医生、就诊日期、时段与挂号费，不暴露内部字段名。 */
    private Map<String, Object> registrationConfirmView(Map<String, Object> payload) {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("scheduleId", payload.get("scheduleId"));
        view.put("departmentName", payload.get("departmentName"));
        view.put("doctorName", payload.get("doctorName"));
        view.put("scheduleDate", payload.get("scheduleDate"));
        view.put("timeSlot", payload.get("timeSlot"));
        view.put("registrationFee", payload.get("registrationFee"));
        return view;
    }

    // -------------------------------------------------------------- records

    private AiAgentRecordSupport.AiAgentRecordDraft chatDraft(CurrentUserInfo currentUser, TriageScope scope,
            TriageChatRequest request, PromptTemplateDefinition template, AiModelResult modelResult,
            Map<String, Object> structuredData, RagQueryResponse rag, ToolExecutionContext executionContext,
            Long sessionId, String pendingActionId) {
        Map<String, Object> metadata = new LinkedHashMap<>(modelResult.metadata());
        metadata.put("agentStage", STAGE_TRIAGE_CHAT);
        metadata.put("degraded", modelResult.mode() == AiCallMode.DEGRADED);
        metadata.put("writeAllowed", scope.writeAllowed());
        metadata.put("resolvedTargetPatientId", scope.patientId());
        return new AiAgentRecordSupport.AiAgentRecordDraft(SCENARIO, "PRE_CONSULTATION",
                sessionId == null ? null : String.valueOf(sessionId), scope.patientId(),
                currentUser.getStaffId(), template.getTemplateVersion(), modelResult.mode(),
                modelResult.status(), chatInputSnapshot(scope, request), structuredData, modelResult.warnings(),
                metadata, executionContext.getTraces(), pendingActionId, null, rag.hit(), ragHitSummary(rag));
    }

    private AiAgentRecordSupport.AiAgentRecordDraft confirmDraft(ClaimedPendingAction claim,
            PromptTemplateDefinition template, AiModelResult modelResult, Map<String, Object> modelInput,
            Map<String, Object> result, ToolExecutionContext executionContext,
            boolean deterministicFallback) {
        Map<String, Object> metadata = new LinkedHashMap<>(modelResult.metadata());
        metadata.put("agentStage", STAGE_TRIAGE_CONFIRMED);
        metadata.put("actionType", claim.actionType().name());
        metadata.put("degraded", modelResult.mode() == AiCallMode.DEGRADED);
        metadata.put("attemptId", claim.attemptId());
        metadata.put("toolCallingMode", deterministicFallback ? "SERVER_FALLBACK_AFTER_MODEL_SKIPPED_TOOL"
                : "MODEL_TOOL_CALL");
        List<String> warnings = new ArrayList<>(modelResult.warnings());
        if (deterministicFallback) {
            warnings.add("MODEL_SKIPPED_TOOL_CALL: 模型两轮均未发起 createRegistration 工具调用，"
                    + "已由服务端按已授权工具补执行挂号，请核对工具轨迹。");
        }
        return new AiAgentRecordSupport.AiAgentRecordDraft(SCENARIO, "REGISTRATION",
                text(result.get("registrationId")), claim.targetPatientId(), claim.actorStaffId(),
                template.getTemplateVersion(), modelResult.mode(), modelResult.status(), modelInput, result,
                warnings, metadata, executionContext.getTraces(), claim.pendingActionId(), null,
                false, null);
    }

    private void markRecordFailed(AiInteractionRecord record, AiAgentRecordSupport.AiAgentRecordDraft draft,
            RuntimeException ex) {
        Map<String, Object> metadata = new LinkedHashMap<>(draft.metadata());
        metadata.put("failureReason", sanitize(ex));
        recordSupport.updateRecord(record, new AiAgentRecordSupport.AiAgentRecordDraft(draft.scenario(),
                draft.businessType(), draft.businessId(), draft.patientId(), draft.operatorStaffId(),
                draft.promptVersion(), draft.mode(), AiCallStatus.FAILED, draft.inputSnapshot(), draft.result(),
                draft.warnings(), metadata, draft.toolCalls(), draft.pendingActionId(), draft.clinicalRuleCode(),
                draft.ragHit(), draft.ragSummary()));
    }

    private Map<String, Object> chatInputSnapshot(TriageScope scope, TriageChatRequest request) {
        Map<String, Object> input = new LinkedHashMap<>();
        putIfPresent(input, "sessionId", request.sessionId());
        putIfPresent(input, "targetPatientId", scope.patientId());
        input.put("message", request.message());
        putIfPresent(input, "chiefComplaint", request.chiefComplaint());
        putIfPresent(input, "symptomDescription", request.symptomDescription());
        putIfPresent(input, "medicalHistory", request.medicalHistory());
        putIfPresent(input, "visitPurpose", request.visitPurpose());
        putIfPresent(input, "departmentId", request.departmentId());
        putIfPresent(input, "selectedScheduleId", request.selectedScheduleId());
        return input;
    }

    private Map<String, Object> chatModelInput(TriageChatRequest request, ConversationContext conversationContext) {
        Map<String, Object> input = new LinkedHashMap<>();
        input.put("userMessage", request.message());
        putIfPresent(input, "chiefComplaint", request.chiefComplaint());
        putIfPresent(input, "symptomDescription", request.symptomDescription());
        putIfPresent(input, "medicalHistory", request.medicalHistory());
        putIfPresent(input, "visitPurpose", request.visitPurpose());
        putIfPresent(input, "departmentId", request.departmentId());
        putIfPresent(input, "selectedScheduleId", request.selectedScheduleId());
        if (conversationContext != null && !conversationContext.history().isEmpty()) {
            input.put("conversationHistory", conversationContext.history());
            input.put("historyInstruction", MULTI_TURN_HISTORY_INSTRUCTION);
        }
        if (conversationContext != null && !conversationContext.extractedInfo().isEmpty()) {
            input.put("knownExtractedInfo", conversationContext.extractedInfo());
        }
        return input;
    }

    /**
     * Loads the transcript and previously extracted facts of the on-going pre-consultation
     * session. Both sources are best-effort: a downstream hiccup degrades to a stateless turn
     * instead of failing the patient's chat.
     */
    private ConversationContext loadConversationContext(CurrentUserInfo currentUser, TriageScope scope,
            TriageChatRequest request, String traceId) {
        if (!scope.writeAllowed() || request.sessionId() == null) {
            return ConversationContext.EMPTY;
        }
        List<Map<String, Object>> history = new ArrayList<>();
        try {
            List<AiPatientClient.TurnMessage> messages = patientClient.listPreConsultationMessages(
                    request.sessionId(), scope.patientId(), actorEnvelope(currentUser, scope, null), traceId);
            if (messages != null && !messages.isEmpty()) {
                int fromIndex = Math.max(0, messages.size() - MAX_HISTORY_MESSAGES);
                for (AiPatientClient.TurnMessage message : messages.subList(fromIndex, messages.size())) {
                    if (message == null || isBlank(message.content())) {
                        continue;
                    }
                    String role = "AI".equalsIgnoreCase(text(message.role())) ? "assistant" : "patient";
                    Map<String, Object> entry = new LinkedHashMap<>();
                    entry.put("role", role);
                    entry.put("content", truncate(message.content(), MAX_HISTORY_MESSAGE_CHARS));
                    history.add(entry);
                }
            }
        } catch (RuntimeException ex) {
            log.warn("Failed to load triage conversation transcript sessionId={} reason={}",
                    request.sessionId(), sanitize(ex));
        }
        Map<String, Object> extractedInfo = loadKnownExtractedInfo(request.sessionId());
        return new ConversationContext(List.copyOf(history), extractedInfo);
    }

    /** Aggregates non-blank facts from earlier TRIAGE_AGENT chat records of the same session. */
    private Map<String, Object> loadKnownExtractedInfo(Long sessionId) {
        Map<String, Object> merged = new LinkedHashMap<>();
        if (sessionId == null) {
            return merged;
        }
        try {
            List<AiInteractionRecord> records = recordSupport.listRecordsByBusiness(SCENARIO,
                    BUSINESS_TYPE_PRE_CONSULTATION, String.valueOf(sessionId));
            for (AiInteractionRecord record : records) {
                Map<String, Object> stored = readMap(record.getResultJson());
                Object rawInfo = stored.get("extractedInfo");
                if (rawInfo instanceof Map<?, ?> map) {
                    map.forEach((key, value) -> {
                        if (key != null && hasMeaningfulValue(value)) {
                            merged.put(String.valueOf(key), value);
                        }
                    });
                }
            }
        } catch (RuntimeException ex) {
            log.warn("Failed to load triage extracted info sessionId={} reason={}", sessionId, sanitize(ex));
        }
        return merged;
    }

    // ------------------------------- structured data / reply normalization

    private Map<String, Object> extractInfo(Map<String, Object> result, TriageChatRequest request,
            Map<String, Object> knownExtractedInfo) {
        Map<String, Object> info = new LinkedHashMap<>();
        if (knownExtractedInfo != null) {
            knownExtractedInfo.forEach((key, value) -> {
                if (key != null && !isBlank(key) && hasMeaningfulValue(value)) {
                    info.put(key, value);
                }
            });
        }
        putIfPresent(info, "chiefComplaint", request.chiefComplaint());
        putIfPresent(info, "symptomDescription", request.symptomDescription());
        putIfPresent(info, "medicalHistory", request.medicalHistory());
        putIfPresent(info, "visitPurpose", request.visitPurpose());
        putIfPresent(info, "departmentId", request.departmentId());
        Object modelInfo = result.get("extractedInfo");
        if (modelInfo instanceof Map<?, ?> map) {
            map.forEach((key, value) -> {
                // A model that lost an earlier fact tends to answer "尚未提供" for it: never let
                // that placeholder erase a value already established in a previous turn.
                if (key != null && hasMeaningfulValue(value)) {
                    info.put(String.valueOf(key), value);
                }
            });
        }
        return info;
    }

    private boolean hasMeaningfulValue(Object value) {
        if (value == null) {
            return false;
        }
        if (value instanceof String stringValue) {
            String trimmed = stringValue.trim();
            return !trimmed.isEmpty() && !MISSING_VALUE_MARKERS.contains(trimmed);
        }
        if (value instanceof Collection<?> collection) {
            return !collection.isEmpty();
        }
        if (value instanceof Map<?, ?> map) {
            return !map.isEmpty();
        }
        return true;
    }

    /**
     * Follow-up questions shown as quick chips. Model questions are kept only when they were not
     * already asked and their topic was not already answered by the patient; when the model gave
     * none, the fallback asks about genuinely missing facts only and never repeats a question an
     * earlier assistant turn already asked. Once a department is recommended the fallback stops
     * interrogating so the patient can pick a schedule.
     */
    private List<String> followUpQuestions(Map<String, Object> result,
            List<Map<String, Object>> recommendedDepartments, ConversationContext conversationContext,
            TriageChatRequest request, String evidenceText) {
        List<String> previousAssistantMessages = previousAssistantMessages(conversationContext);
        List<String> questions = new ArrayList<>();
        for (String question : stringList(result.get("followUpQuestions"))) {
            String cleaned = question == null ? "" : question.trim();
            if (cleaned.isEmpty() || questions.contains(cleaned)) {
                continue;
            }
            if (wasAskedBefore(cleaned, previousAssistantMessages)) {
                continue;
            }
            if (topicAlreadyAnswered(cleaned, evidenceText)) {
                continue;
            }
            questions.add(cleaned);
            if (questions.size() >= MAX_FOLLOW_UP_QUESTIONS) {
                break;
            }
        }
        if (!questions.isEmpty()) {
            return questions;
        }
        if (!recommendedDepartments.isEmpty()) {
            return List.of();
        }
        return defaultFollowUpQuestions(evidenceText, previousAssistantMessages);
    }

    private List<String> defaultFollowUpQuestions(String evidenceText, List<String> previousAssistantMessages) {
        String haystack = normalizeEvidence(evidenceText);
        List<String> defaults = new ArrayList<>();
        if (!DURATION_PATTERN.matcher(haystack).find()) {
            defaults.add("症状从什么时候开始的？");
        }
        if (!containsAny(haystack, "发热", "发烧", "低热", "高热", "体温", "寒战", "胸闷", "胸痛",
                "呼吸困难", "气短", "气喘", "咳痰", "痰", "头痛", "头晕", "恶心", "呕吐", "腹泻", "腹痛",
                "皮疹", "心悸", "鼻塞", "流涕", "咽痛", "喉咙")) {
            defaults.add("是否伴有发热、胸闷或呼吸困难？");
        }
        if (!containsAny(haystack, "过敏", "青霉素", "头孢", "既往", "病史", "高血压", "糖尿病",
                "慢性病", "手术", "用药", "服药", "吃药", "无基础病")) {
            defaults.add("是否有药物或食物过敏史，或既往病史？");
        }
        if (defaults.isEmpty()) {
            defaults.add("目前还有哪些不适，或正在使用什么药物？");
        }
        return defaults.stream()
                .filter(question -> !wasAskedBefore(question, previousAssistantMessages))
                .limit(MAX_FOLLOW_UP_QUESTIONS)
                .toList();
    }

    private List<String> previousAssistantMessages(ConversationContext conversationContext) {
        if (conversationContext == null || conversationContext.history().isEmpty()) {
            return List.of();
        }
        List<String> messages = new ArrayList<>();
        for (Map<String, Object> entry : conversationContext.history()) {
            if (entry != null && "assistant".equals(entry.get("role"))) {
                String content = text(entry.get("content"));
                if (!content.isBlank()) {
                    messages.add(content);
                }
            }
        }
        return messages;
    }

    private boolean wasAskedBefore(String question, List<String> previousAssistantMessages) {
        String normalizedQuestion = normalizeQuestion(question);
        for (String message : previousAssistantMessages) {
            String normalizedMessage = normalizeQuestion(message);
            if (normalizedQuestion.length() >= 4 && normalizedMessage.contains(normalizedQuestion)) {
                return true;
            }
            if (asksSameTopic(question, message)) {
                return true;
            }
        }
        return false;
    }

    /**
     * Topic-level duplicate detection across differently worded questions ("是否伴有发热？" vs
     * "有没有发烧？") so a replayed transcript never produces the same question twice.
     */
    private boolean asksSameTopic(String question, String previousMessage) {
        String asked = question == null ? "" : question;
        String said = previousMessage == null ? "" : previousMessage;
        if (containsAny(asked, "过敏", "青霉素", "头孢")) {
            return containsAny(said, "过敏", "青霉素", "头孢");
        }
        if (containsAny(asked, "既往", "病史", "基础疾病", "慢性病")) {
            return containsAny(said, "既往", "病史", "基础疾病", "慢性病");
        }
        if (containsAny(asked, "用药", "服药", "吃药", "药物")) {
            return containsAny(said, "用药", "服药", "吃药", "什么药");
        }
        if (containsAny(asked, "多久", "多长时间", "持续", "什么时候开始", "几天")) {
            return DURATION_PATTERN.matcher(said).find();
        }
        if (containsAny(asked, "发热", "发烧", "体温", "低热", "高热")) {
            return containsAny(said, "发热", "发烧", "体温", "低热", "高热");
        }
        if (containsAny(asked, "接触史", "接触")) {
            return containsAny(said, "接触史", "接触");
        }
        return false;
    }

    /** True when the patient has already answered the topic the follow-up question asks about. */
    private boolean topicAlreadyAnswered(String question, String evidenceText) {
        String haystack = normalizeEvidence(evidenceText);
        if (containsAny(question, "过敏", "青霉素", "头孢")) {
            return containsAny(haystack, "过敏", "青霉素", "头孢", "头孢菌素");
        }
        if (containsAny(question, "既往", "病史", "基础疾病", "慢性病")) {
            return containsAny(haystack, "既往", "病史", "慢性病", "高血压", "糖尿病", "无基础病");
        }
        if (containsAny(question, "用药", "服药", "吃药", "药物")) {
            return containsAny(haystack, "用药", "服药", "吃药", "没吃药", "未用药");
        }
        if (containsAny(question, "多久", "多长时间", "持续", "什么时候开始", "几天")) {
            return DURATION_PATTERN.matcher(haystack).find();
        }
        if (containsAny(question, "发热", "发烧", "体温", "低热", "高热")) {
            return containsAny(haystack, "发热", "发烧", "体温", "低热", "高热");
        }
        if (containsAny(question, "接触史", "接触")) {
            return containsAny(haystack, "接触史", "接触");
        }
        return false;
    }

    private List<Map<String, Object>> recommendedDepartments(Map<String, Object> result,
            List<AiCatalogClient.Department> departments, String evidenceText) {
        List<Map<String, Object>> recommended = parseModelRecommendedDepartments(result, departments);
        if (!recommended.isEmpty()) {
            return recommended;
        }
        return keywordRecommendedDepartments(departments, evidenceText);
    }

    private List<Map<String, Object>> parseModelRecommendedDepartments(Map<String, Object> result,
            List<AiCatalogClient.Department> departments) {
        List<Map<String, Object>> recommended = new ArrayList<>();
        Object raw = result.get("recommendedDepartments");
        if (raw instanceof List<?> list) {
            for (Object item : list) {
                Map<String, Object> entry = new LinkedHashMap<>();
                if (item instanceof Map<?, ?> map) {
                    Map<String, Object> rawMap = new LinkedHashMap<>();
                    map.forEach((key, value) -> {
                        if (key != null) {
                            rawMap.put(String.valueOf(key), value);
                        }
                    });
                    String departmentName = firstNonBlank(text(rawMap.get("departmentName")),
                            text(rawMap.get("department")), text(rawMap.get("name")));
                    Long departmentId = optionalLong(rawMap.get("departmentId"));
                    if (departmentId == null) {
                        departmentId = optionalLong(rawMap.get("id"));
                    }
                    String reason = firstNonBlank(text(rawMap.get("reason")),
                            text(rawMap.get("recommendReason")), text(rawMap.get("explanation")));
                    rawMap.remove("department");
                    rawMap.remove("name");
                    rawMap.remove("id");
                    rawMap.remove("recommendReason");
                    rawMap.remove("explanation");
                    if (!departmentName.isBlank()) {
                        rawMap.put("departmentName", departmentName);
                    }
                    if (departmentId != null) {
                        rawMap.put("departmentId", departmentId);
                    }
                    if (reason.isBlank()) {
                        rawMap.remove("reason");
                    } else {
                        rawMap.put("reason", reason);
                    }
                    entry.putAll(rawMap);
                } else if (item != null && !String.valueOf(item).isBlank()) {
                    entry.put("departmentName", String.valueOf(item).trim());
                } else {
                    continue;
                }
                enrichDepartmentId(entry, departments);
                recommended.add(entry);
            }
        }
        return recommended;
    }

    /**
     * Deterministic triage fallback: when the model omits {@code recommendedDepartments} (free
     * text answer, degraded provider round, ...) match the conversation evidence against the
     * real catalog {@code triageKeywords} so the patient still gets an actionable department
     * instead of an endless questionnaire.
     */
    private List<Map<String, Object>> keywordRecommendedDepartments(List<AiCatalogClient.Department> departments,
            String evidenceText) {
        if (departments == null || departments.isEmpty() || isBlank(evidenceText)) {
            return List.of();
        }
        String haystack = normalizeEvidence(evidenceText);
        List<ScoredDepartment> scored = new ArrayList<>();
        for (AiCatalogClient.Department department : departments) {
            if (department == null || !Boolean.TRUE.equals(department.triageEnabled())
                    || isBlank(department.name()) || isBlank(department.triageKeywords())) {
                continue;
            }
            if (department.status() != null && !"ENABLED".equalsIgnoreCase(department.status())) {
                continue;
            }
            int score = 0;
            List<String> matched = new ArrayList<>();
            for (String rawKeyword : KEYWORD_SPLIT.split(department.triageKeywords().trim())) {
                String keyword = rawKeyword.trim();
                if (keyword.length() < 2) {
                    continue;
                }
                if (haystack.contains(keyword.toLowerCase(Locale.ROOT))) {
                    score += keyword.length() + 1;
                    matched.add(keyword);
                }
            }
            if (score > 0) {
                scored.add(new ScoredDepartment(department, score, matched));
            }
        }
        scored.sort(Comparator.comparingInt(ScoredDepartment::score).reversed()
                .thenComparing(item -> item.department().id(), Comparator.nullsLast(Comparator.naturalOrder())));
        List<Map<String, Object>> result = new ArrayList<>();
        for (ScoredDepartment item : scored) {
            if (result.size() >= MAX_RECOMMENDED_DEPARTMENTS) {
                break;
            }
            Map<String, Object> entry = new LinkedHashMap<>();
            entry.put("departmentName", item.department().name());
            if (item.department().id() != null) {
                entry.put("departmentId", item.department().id());
            }
            entry.put("reason", "描述中提到“" + String.join("、", item.matchedKeywords()) + "”，与"
                    + item.department().name() + "常见接诊范围相符");
            result.add(entry);
        }
        return result;
    }

    private String normalizeEvidence(String evidence) {
        String lower = evidence == null ? "" : evidence.toLowerCase(Locale.ROOT);
        StringBuilder normalized = new StringBuilder(lower);
        SYMPTOM_ALIASES.forEach((alias, canonical) -> {
            if (lower.contains(alias)) {
                normalized.append(' ').append(canonical);
            }
        });
        // "我家宝宝发烧还拉稀" should reach paediatrics ("儿童发热"/"儿童腹泻"), not just internal medicine.
        boolean childContext = CHILD_MARKERS.stream().anyMatch(lower::contains);
        if (childContext) {
            for (String symptom : CHILD_SYMPTOMS) {
                if (normalized.indexOf(symptom) >= 0) {
                    normalized.append(" 儿童").append(symptom);
                }
            }
        }
        return normalized.toString();
    }

    private String triageEvidenceText(TriageChatRequest request, ConversationContext conversationContext,
            Map<String, Object> extractedInfo) {
        StringBuilder evidence = new StringBuilder();
        appendEvidence(evidence, request.chiefComplaint());
        appendEvidence(evidence, request.symptomDescription());
        appendEvidence(evidence, request.medicalHistory());
        appendEvidence(evidence, request.visitPurpose());
        appendEvidence(evidence, request.message());
        if (extractedInfo != null) {
            extractedInfo.values().forEach(value -> appendEvidence(evidence, flattenValue(value)));
        }
        if (conversationContext != null && conversationContext.history() != null) {
            for (Map<String, Object> entry : conversationContext.history()) {
                if (entry != null && "patient".equals(entry.get("role"))) {
                    appendEvidence(evidence, text(entry.get("content")));
                }
            }
        }
        return evidence.toString();
    }

    private void appendEvidence(StringBuilder evidence, String value) {
        if (value != null && !value.isBlank()) {
            evidence.append(value.trim()).append(' ');
        }
    }

    private String flattenValue(Object value) {
        if (value == null) {
            return "";
        }
        if (value instanceof Collection<?> collection) {
            List<String> parts = new ArrayList<>();
            collection.forEach(item -> {
                String part = text(item);
                if (!part.isBlank()) {
                    parts.add(part);
                }
            });
            return String.join(" ", parts);
        }
        return text(value);
    }

    private boolean containsAny(String haystack, String... needles) {
        if (haystack == null) {
            return false;
        }
        for (String needle : needles) {
            if (needle != null && !needle.isBlank() && haystack.contains(needle)) {
                return true;
            }
        }
        return false;
    }

    private String normalizeQuestion(String value) {
        return QUESTION_PUNCTUATION.matcher(value == null ? "" : value).replaceAll("");
    }

    private List<Map<String, Object>> enrichDepartmentIds(List<Map<String, Object>> recommended,
            List<AiCatalogClient.Department> departments) {
        for (Map<String, Object> entry : recommended) {
            enrichDepartmentId(entry, departments);
        }
        return recommended;
    }

    private void enrichDepartmentId(Map<String, Object> entry, List<AiCatalogClient.Department> departments) {
        if (entry == null || optionalLong(entry.get("departmentId")) != null) {
            return;
        }
        String departmentName = text(entry.get("departmentName"));
        if (departmentName.isBlank() || departments == null) {
            return;
        }
        for (AiCatalogClient.Department department : departments) {
            if (department != null && department.name() != null && department.name().equals(departmentName)) {
                entry.put("departmentId", department.id());
                if (department.triageKeywords() != null && !department.triageKeywords().isBlank()) {
                    entry.put("triageKeywords", department.triageKeywords());
                }
                return;
            }
        }
    }

    private Long firstDepartmentId(List<Map<String, Object>> recommendedDepartments) {
        for (Map<String, Object> entry : recommendedDepartments) {
            Long departmentId = optionalLong(entry.get("departmentId"));
            if (departmentId != null) {
                return departmentId;
            }
        }
        return null;
    }

    private List<Map<String, Object>> scheduleViews(List<AiCatalogClient.AvailableSchedule> schedules,
            List<Map<String, Object>> recommendedDepartments) {
        List<Map<String, Object>> views = new ArrayList<>();
        for (AiCatalogClient.AvailableSchedule schedule : schedules) {
            if (schedule != null) {
                views.add(scheduleView(schedule));
            }
        }
        Set<Long> recommendedDepartmentIds = new LinkedHashSet<>();
        for (Map<String, Object> entry : recommendedDepartments) {
            Long departmentId = optionalLong(entry.get("departmentId"));
            if (departmentId != null) {
                recommendedDepartmentIds.add(departmentId);
            }
        }
        if (recommendedDepartmentIds.isEmpty()) {
            return views;
        }
        List<Map<String, Object>> filtered = views.stream().filter(view -> {
            Long departmentId = optionalLong(view.get("departmentId"));
            return departmentId != null && recommendedDepartmentIds.contains(departmentId);
        }).toList();
        return filtered.isEmpty() ? views : filtered;
    }

    private Map<String, Object> scheduleView(AiCatalogClient.AvailableSchedule schedule) {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("scheduleId", schedule.scheduleId());
        view.put("doctorProfileId", schedule.doctorProfileId());
        view.put("staffId", schedule.staffId());
        view.put("doctorName", schedule.doctorName());
        view.put("departmentId", schedule.departmentId());
        view.put("departmentName", schedule.departmentName());
        view.put("scheduleDate", schedule.scheduleDate() == null ? null : schedule.scheduleDate().toString());
        view.put("timeSlot", schedule.timeSlot());
        view.put("remainingQuota", schedule.remainingQuota());
        view.put("registrationFee", schedule.registrationFee());
        view.put("status", schedule.status());
        return view;
    }

    private AiCatalogClient.AvailableSchedule resolveSelectedSchedule(Map<String, Object> modelResult,
            TriageChatRequest request, List<AiCatalogClient.AvailableSchedule> schedules) {
        if (request.selectedScheduleId() != null) {
            return findSchedule(schedules, request.selectedScheduleId());
        }
        Long modelSelectedScheduleId = optionalLong(modelResult.get("selectedScheduleId"));
        if (modelSelectedScheduleId == null) {
            return null;
        }
        AiCatalogClient.AvailableSchedule selected = findSchedule(schedules, modelSelectedScheduleId);
        if (selected == null) {
            log.warn("AI triage model selected scheduleId={} which is not an available schedule; ignoring",
                    modelSelectedScheduleId);
        }
        return selected;
    }

    private AiCatalogClient.AvailableSchedule findSchedule(List<AiCatalogClient.AvailableSchedule> schedules,
            Long scheduleId) {
        if (scheduleId == null) {
            return null;
        }
        for (AiCatalogClient.AvailableSchedule schedule : schedules) {
            if (schedule != null && scheduleId.equals(schedule.scheduleId())) {
                return schedule;
            }
        }
        return null;
    }

    private String chatReply(AiModelResult modelResult, List<Map<String, Object>> recommendedDepartments,
            List<Map<String, Object>> availableSchedules) {
        String departmentAdvice = departmentAdvice(recommendedDepartments, availableSchedules);
        if (modelResult.mode() != AiCallMode.DEGRADED) {
            String modelReply = patientFacingReply(firstNonBlank(text(modelResult.result().get("reply")),
                    text(modelResult.result().get("assistantReply")), text(modelResult.result().get("summary"))));
            if (!modelReply.isBlank()) {
                // A free-text model answer often forgets to name the department even though the
                // structured recommendation exists; always surface the actionable conclusion.
                if (!departmentAdvice.isBlank()
                        && !mentionsAnyDepartment(modelReply, recommendedDepartments)) {
                    return modelReply + "\n\n" + departmentAdvice;
                }
                return modelReply;
            }
        }
        if (!departmentAdvice.isBlank()) {
            return departmentAdvice;
        }
        return "请补充主诉、症状持续时间和伴随症状，我将为您推荐科室与可挂号医生。";
    }

    /**
     * Removes the internal RAG evidence block ("以上知识库依据摘要（已命中）：...") that the
     * grounding prompt makes the model append to its answer. The hit/miss record itself stays in
     * the audit data (<code>ragHitSummary</code>, <code>ragHits</code>); patients only see advice.
     */
    private String patientFacingReply(String reply) {
        if (reply == null || reply.isBlank()) {
            return "";
        }
        java.util.regex.Matcher matcher = INTERNAL_EVIDENCE_HEADING.matcher(reply);
        if (!matcher.find()) {
            return reply.trim();
        }
        String visible = reply.substring(0, matcher.start()).trim();
        return visible;
    }

    private String departmentAdvice(List<Map<String, Object>> recommendedDepartments,
            List<Map<String, Object>> availableSchedules) {
        List<String> parts = new ArrayList<>();
        for (Map<String, Object> entry : recommendedDepartments) {
            String name = text(entry.get("departmentName"));
            if (name.isBlank()) {
                continue;
            }
            String reason = text(entry.get("reason"));
            parts.add(reason.isBlank() ? name : name + "（" + reason + "）");
        }
        if (parts.isEmpty()) {
            return "";
        }
        StringBuilder advice = new StringBuilder("建议就诊科室：").append(String.join("、", parts));
        if (availableSchedules != null && !availableSchedules.isEmpty()) {
            advice.append("。当前可挂号排班 ").append(availableSchedules.size())
                    .append(" 个，请在下方选择出诊医生排班，确认后为您提交挂号。");
        } else {
            advice.append("。当前暂无可挂号排班，可稍后重试或到院现场挂号。");
        }
        return advice.toString();
    }

    private boolean mentionsAnyDepartment(String reply, List<Map<String, Object>> recommendedDepartments) {
        for (Map<String, Object> entry : recommendedDepartments) {
            String name = text(entry.get("departmentName"));
            if (!name.isBlank() && reply.contains(name)) {
                return true;
            }
        }
        return false;
    }

    private String confirmReply(AiModelResult modelResult, AiRegistrationClient.AiRegistration registration) {
        String defaultReply = "挂号已确认：单号 " + registration.registrationNo() + "，状态 "
                + registration.status() + "，应付挂号费 " + registration.registrationFee() + "，请及时支付。";
        if (modelResult.mode() == AiCallMode.DEGRADED) {
            return defaultReply;
        }
        String modelReply = firstNonBlank(text(modelResult.result().get("reply")),
                text(modelResult.result().get("summary")));
        return modelReply.isBlank() ? defaultReply : modelReply;
    }

    private Map<String, Object> registrationResult(AiRegistrationClient.AiRegistration registration,
            ClaimedPendingAction claim, Long scheduleId, Long preConsultationSessionId) {
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("pendingActionId", claim.pendingActionId());
        result.put("actionType", claim.actionType().name());
        result.put("scheduleId", scheduleId);
        putIfPresent(result, "preConsultationSessionId", preConsultationSessionId);
        putIfPresent(result, "registrationId", registration.registrationId());
        putIfPresent(result, "registrationNo", registration.registrationNo());
        putIfPresent(result, "status", registration.status());
        putIfPresent(result, "registrationFee", registration.registrationFee());
        putIfPresent(result, "chargeBillId", registration.chargeBillId());
        return result;
    }

    // ----------------------------------------------------------------- rag

    private String ragKeyword(TriageChatRequest request) {
        List<String> parts = new ArrayList<>();
        addKeywordPart(parts, request.message());
        addKeywordPart(parts, request.chiefComplaint());
        addKeywordPart(parts, request.symptomDescription());
        addKeywordPart(parts, request.medicalHistory());
        addKeywordPart(parts, request.visitPurpose());
        String keyword = String.join(" ", parts).trim();
        if (keyword.isBlank()) {
            return SCENARIO.name();
        }
        return keyword.length() > MAX_RAG_KEYWORD_LENGTH ? keyword.substring(0, MAX_RAG_KEYWORD_LENGTH) : keyword;
    }

    private void addKeywordPart(List<String> parts, String value) {
        if (value == null || value.isBlank()) {
            return;
        }
        parts.add(value.trim());
    }

    private Map<String, Object> ragContext(RagQueryResponse rag) {
        Map<String, Object> context = new LinkedHashMap<>();
        context.put("scenario", rag.scenario() == null ? null : rag.scenario().name());
        context.put("keyword", rag.keyword());
        context.put("hit", rag.hit());
        context.put("warnings", rag.warnings());
        context.put("metadata", rag.metadata());
        context.put("hits", rag.hits());
        context.put("instruction", rag.hit()
                ? "Use the matched knowledge chunks as grounding context for the triage recommendation."
                : "No knowledge chunk matched; do not invent RAG evidence.");
        return context;
    }

    private Map<String, Object> confirmationRagContext() {
        Map<String, Object> context = new LinkedHashMap<>();
        context.put("hit", false);
        context.put("hits", List.of());
        context.put("instruction", "Registration confirmation does not use knowledge retrieval; the write "
                + "result must come from the createRegistration tool only.");
        return context;
    }

    private String ragHitSummary(RagQueryResponse rag) {
        return rag.hit()
                ? "RAG_HIT: " + rag.hits().size() + " knowledge chunks matched active vector index"
                : "RAG_MISSED: active vector index returned no knowledge chunks";
    }

    // ---------------------------------------------------------------- utils

    private String requireIdempotencyKey(String idempotencyKey) {
        if (idempotencyKey == null || idempotencyKey.isBlank()) {
            throw new BusinessException(ErrorCode.VALIDATION_FAILED, "Idempotency-Key is required");
        }
        String trimmed = idempotencyKey.trim();
        if (trimmed.length() > MAX_IDEMPOTENCY_KEY_LENGTH) {
            throw new BusinessException(ErrorCode.VALIDATION_FAILED, "Idempotency-Key is too long");
        }
        return trimmed;
    }

    private void requireAuthenticated(CurrentUserInfo currentUser) {
        if (currentUser == null || currentUser.getActiveRole() == null) {
            throw new BusinessException(ErrorCode.AUTH_REQUIRED);
        }
    }

    private String traceIdOf(ToolExecutionContext executionContext, String fallbackTraceId) {
        if (executionContext != null && !isBlank(executionContext.getTraceId())) {
            return executionContext.getTraceId();
        }
        return fallbackTraceId;
    }

    private LocalDate dateArgument(Object value) {
        if (value == null || value.toString().isBlank()) {
            return null;
        }
        try {
            return LocalDate.parse(value.toString().trim());
        } catch (DateTimeParseException ex) {
            throw new BusinessException(ErrorCode.VALIDATION_FAILED,
                    "invalid date argument for AI triage tool: " + value);
        }
    }

    private Long optionalLong(Object value) {
        if (value == null) {
            return null;
        }
        if (value instanceof Number number) {
            return number.longValue();
        }
        String text = value.toString().trim();
        if (text.isEmpty()) {
            return null;
        }
        try {
            return Long.valueOf(text);
        } catch (NumberFormatException ex) {
            return null;
        }
    }

    private List<String> stringList(Object value) {
        if (!(value instanceof List<?> list)) {
            return List.of();
        }
        List<String> values = new ArrayList<>();
        for (Object item : list) {
            if (item instanceof Map<?, ?> map) {
                String question = firstNonBlank(text(map.get("question")), text(map.get("text")));
                if (!question.isBlank()) {
                    values.add(question);
                }
                continue;
            }
            if (item != null && !item.toString().isBlank()) {
                values.add(item.toString().trim());
            }
        }
        return values;
    }

    private Map<String, Object> readMap(String json) {
        if (json == null || json.isBlank()) {
            return Map.of();
        }
        try {
            return objectMapper.readValue(json, MAP_TYPE);
        } catch (JsonProcessingException ex) {
            throw new BusinessException(ErrorCode.INTERNAL_ERROR, "pending action payload parsing failed");
        }
    }

    private String sha256Hex(String value) {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            return HexFormat.of().formatHex(digest.digest((value == null ? "" : value)
                    .getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException ex) {
            throw new BusinessException(ErrorCode.INTERNAL_ERROR, "pending action payload digest failed");
        }
    }

    private void putIfPresent(Map<String, Object> target, String key, Object value) {
        if (value == null) {
            return;
        }
        if (value instanceof String text && text.isBlank()) {
            return;
        }
        target.put(key, value);
    }

    private String firstNonBlank(String... values) {
        for (String value : values) {
            if (value != null && !value.isBlank()) {
                return value.trim();
            }
        }
        return "";
    }

    private String text(Object value) {
        return value == null ? "" : value.toString().trim();
    }

    private boolean isBlank(String value) {
        return value == null || value.isBlank();
    }

    private String truncate(String value, int maxLength) {
        if (value == null) {
            return null;
        }
        String trimmed = value.trim();
        return trimmed.length() <= maxLength ? trimmed : trimmed.substring(0, maxLength);
    }

    private String sanitize(RuntimeException ex) {
        if (ex == null) {
            return "unknown";
        }
        String message = ex.getMessage();
        if (message == null || message.isBlank()) {
            message = ex.getClass().getSimpleName();
        }
        String sanitized = message.replaceAll("(?i)sk-[a-z0-9_-]+", "sk-***");
        return sanitized.length() > MAX_FAILURE_LENGTH
                ? sanitized.substring(0, MAX_FAILURE_LENGTH)
                : sanitized;
    }

    private record TriageScope(Long patientId, boolean writeAllowed) {
    }

    /** A catalog department scored against the conversation evidence by triage keywords. */
    private record ScoredDepartment(AiCatalogClient.Department department, int score,
            List<String> matchedKeywords) {
    }

    /** Prior turns of the same pre-consultation session: transcript plus accumulated facts. */
    private record ConversationContext(List<Map<String, Object>> history, Map<String, Object> extractedInfo) {

        private static final ConversationContext EMPTY = new ConversationContext(List.of(), Map.of());
    }

    private static final class TriageToolState {

        private final AtomicReference<List<AiCatalogClient.Department>> departments =
                new AtomicReference<>(List.of());
        private final AtomicReference<Long> schedulesDepartmentId = new AtomicReference<>();
        private final AtomicReference<List<AiCatalogClient.AvailableSchedule>> schedules =
                new AtomicReference<>(List.of());
        private final List<String> warnings = Collections.synchronizedList(new ArrayList<>());
    }
}
