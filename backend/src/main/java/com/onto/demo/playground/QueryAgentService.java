package com.onto.demo.playground;

import com.anthropic.client.AnthropicClient;
import com.anthropic.client.okhttp.AnthropicOkHttpClient;
import com.anthropic.core.JsonValue;
import com.anthropic.models.messages.ContentBlock;
import com.anthropic.models.messages.Message;
import com.anthropic.models.messages.MessageCreateParams;
import com.anthropic.models.messages.MessageParam;
import com.anthropic.models.messages.StopReason;
import com.anthropic.models.messages.ThinkingConfigAdaptive;
import com.anthropic.models.messages.Tool;
import com.anthropic.models.messages.ToolResultBlockParam;
import com.anthropic.models.messages.ToolUseBlock;
import com.anthropic.models.messages.ContentBlockParam;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.onto.demo.aimodeling.OpenAiCompatClient;
import com.onto.demo.common.BizException;
import com.onto.demo.entity.LinkDef;
import com.onto.demo.entity.ObjectTypeDef;
import com.onto.demo.entity.PropertyDef;
import com.onto.demo.repository.LinkDefRepository;
import com.onto.demo.repository.ObjectTypeDefRepository;
import com.onto.demo.repository.PropertyDefRepository;
import com.onto.demo.service.ObjectQueryService;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.io.DefaultResourceLoader;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.io.InputStream;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 查询体验（playground）：模拟「用户端」收到业务语言 query 后的执行环节——
 * 大模型 tool-use 循环调用本体检索/取数接口，多跳取数后作答，并记录链路上每一步的输入/输出。
 * 仅做体验演示，不属于产品主流程模块。
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class QueryAgentService {

    private final ObjectQueryService objectQueryService;
    private final ObjectTypeDefRepository objectTypeRepo;
    private final PropertyDefRepository propertyRepo;
    private final LinkDefRepository linkRepo;
    private final ObjectMapper objectMapper;
    private final OpenAiCompatClient openAiCompatClient;
    private final org.springframework.core.env.Environment environment;

    @Value("${app.ai.provider:none}")
    private String provider;

    @Value("${app.ai.model:xopdeepseekv4flash}")
    private String model;

    @Value("${app.ai.max-tokens:16000}")
    private long maxTokens;

    @Value("${app.ai.api-key:}")
    private String apiKey;

    @Value("${app.ai.query-prompt-template:classpath:prompts/query-agent-prompt.md}")
    private String promptTemplatePath;

    @Value("${app.ai.query-max-rounds:8}")
    private int maxRounds;

    public boolean ready() {
        return ("anthropic".equals(provider) || "iflytek".equals(provider))
                && apiKey != null && !apiKey.isBlank();
    }

    public Map<String, Object> status() {
        Map<String, Object> s = new LinkedHashMap<>();
        s.put("provider", provider);
        s.put("model", model);
        s.put("ai_ready", ready());
        s.put("max_rounds", maxRounds);
        s.put("models", org.springframework.boot.context.properties.bind.Binder.get(environment)
                .bind("app.ai.models", org.springframework.boot.context.properties.bind.Bindable
                        .listOf(Map.class))
                .orElse(List.of()));
        return s;
    }

    /** 跑完整执行链路，返回最终答案 + 每个环节的输入/输出 */
    public Map<String, Object> run(String query, String roleCode) {
        if (query == null || query.isBlank()) {
            throw new BizException("请输入要体验的业务问题");
        }
        if (!ready()) {
            throw new BizException("AI 服务未配置：请在 backend/config/application-local.yml 配置 app.ai"
                    + "（参考同目录 .example），配置后重启后端即可体验真实执行链路");
        }
        String systemPrompt = buildSystemPrompt();
        return "iflytek".equals(provider) ? runIflytek(query, systemPrompt, roleCode)
                : runAnthropic(query, systemPrompt, roleCode);
    }

    /** 讯飞 MaaS（OpenAI 兼容）tool-use 循环 */
    @SuppressWarnings("unchecked")
    private Map<String, Object> runIflytek(String query, String systemPrompt, String roleCode) {
        List<Map<String, Object>> steps = new ArrayList<>();
        long begin = System.currentTimeMillis();
        long totalIn = 0;
        long totalOut = 0;
        int llmCalls = 0;
        int toolCalls = 0;
        String answer = null;

        List<Map<String, Object>> messages = new ArrayList<>();
        messages.add(Map.of("role", "system", "content", systemPrompt));
        messages.add(Map.of("role", "user", "content", query));
        List<Map<String, Object>> tools = openAiTools();

        for (int round = 1; round <= maxRounds; round++) {
            // 完整 prompt 快照：本轮实际发送给模型的整个请求（消息全量 + 工具定义），供链路展示
            Map<String, Object> promptSnapshot = new LinkedHashMap<>();
            promptSnapshot.put("request", Map.of("model", model, "max_tokens", maxTokens,
                    "tool_choice", "auto"));
            promptSnapshot.put("messages", objectMapper.convertValue(messages,
                    new TypeReference<List<Map<String, Object>>>() {
                    }));
            promptSnapshot.put("tools", tools);

            Map<String, Object> r = openAiCompatClient.chat(model, messages, tools);
            Map<String, Object> message = (Map<String, Object>) r.get("message");
            if (message == null) {
                throw new BizException("AI 响应缺少 message");
            }
            Map<String, Object> usage = (Map<String, Object>) r.getOrDefault("usage", Map.of());
            llmCalls++;
            totalIn += longOf(usage.get("prompt_tokens"));
            totalOut += longOf(usage.get("completion_tokens"));

            String text = message.get("content") == null ? "" : String.valueOf(message.get("content"));
            List<Map<String, Object>> modelToolCalls =
                    message.get("tool_calls") instanceof List<?> l
                            ? (List<Map<String, Object>>) (List<?>) l : List.of();

            Map<String, Object> llmOut = new LinkedHashMap<>();
            if (message.get("reasoning_content") != null
                    && !String.valueOf(message.get("reasoning_content")).isBlank()) {
                llmOut.put("thinking_excerpt", excerpt(String.valueOf(message.get("reasoning_content"))));
            }
            if (!text.isBlank()) {
                llmOut.put("text", text);
            }
            List<Map<String, Object>> parsedCalls = new ArrayList<>();
            for (Map<String, Object> tc : modelToolCalls) {
                Map<String, Object> fn = (Map<String, Object>) tc.get("function");
                parsedCalls.add(Map.of(
                        "id", String.valueOf(tc.get("id")),
                        "tool", String.valueOf(fn.get("name")),
                        "input", parseArgs(fn.get("arguments"))));
            }
            if (!parsedCalls.isEmpty()) {
                llmOut.put("tool_calls", parsedCalls);
            }
            Map<String, Object> llmMeta = new LinkedHashMap<>();
            llmMeta.put("model", model);
            llmMeta.put("latency_ms", r.get("latency_ms"));
            llmMeta.put("input_tokens", usage.get("prompt_tokens"));
            llmMeta.put("output_tokens", usage.get("completion_tokens"));
            llmMeta.put("stop_reason", String.valueOf(r.get("finish_reason")));
            steps.add(step(steps.size() + 1, "llm", "大模型决策 · 第 " + round + " 轮",
                    promptSnapshot, llmOut, llmMeta));

            messages.add(message);

            if (parsedCalls.isEmpty()) {
                answer = text;
                break;
            }

            for (Map<String, Object> call : parsedCalls) {
                toolCalls++;
                long t1 = System.currentTimeMillis();
                String toolName = String.valueOf(call.get("tool"));
                Map<String, Object> args = (Map<String, Object>) call.get("input");
                Map<String, Object> out = execTool(toolName, args, roleCode);
                steps.add(step(steps.size() + 1, "tool", "工具执行 · " + toolName,
                        Map.of("http", httpEquiv(toolName, args), "args", args),
                        out, Map.of("latency_ms", System.currentTimeMillis() - t1)));
                messages.add(Map.of("role", "tool",
                        "tool_call_id", String.valueOf(call.get("id")),
                        "content", toJson(out)));
            }
        }
        return assembleResult(query, answer, systemPrompt, steps,
                "iflytek", llmCalls, toolCalls, totalIn, totalOut, begin);
    }

    /** Anthropic 官方 SDK tool-use 循环 */
    private Map<String, Object> runAnthropic(String query, String systemPrompt, String roleCode) {
        List<Map<String, Object>> steps = new ArrayList<>();
        long begin = System.currentTimeMillis();
        long totalIn = 0;
        long totalOut = 0;
        int llmCalls = 0;
        int toolCalls = 0;
        String answer = null;

        AnthropicClient client = AnthropicOkHttpClient.builder().apiKey(apiKey).build();
        List<MessageParam> history = new ArrayList<>();
        history.add(MessageParam.builder().role(MessageParam.Role.USER).content(query).build());
        Object nextLlmInput = List.of(Map.of("role", "user", "content", query));

        for (int round = 1; round <= maxRounds; round++) {
            long t0 = System.currentTimeMillis();
            Message response;
            try {
                MessageCreateParams.Builder b = MessageCreateParams.builder()
                        .model(model)
                        .maxTokens(maxTokens)
                        .thinking(ThinkingConfigAdaptive.builder().build())
                        .system(systemPrompt)
                        .addTool(searchTool())
                        .addTool(getObjectTool());
                history.forEach(b::addMessage);
                response = client.messages().create(b.build());
            } catch (Exception e) {
                log.error("查询体验 LLM 调用失败 model={} round={}", model, round, e);
                throw new BizException("AI 调用失败: " + e.getMessage());
            }
            llmCalls++;
            totalIn += response.usage().inputTokens();
            totalOut += response.usage().outputTokens();

            // 拆解本轮模型输出
            StringBuilder text = new StringBuilder();
            StringBuilder thinking = new StringBuilder();
            List<ToolUseBlock> toolUses = new ArrayList<>();
            for (ContentBlock block : response.content()) {
                block.text().ifPresent(t -> text.append(t.text()));
                block.thinking().ifPresent(t -> thinking.append(t.thinking()));
                block.toolUse().ifPresent(toolUses::add);
            }

            Map<String, Object> llmOut = new LinkedHashMap<>();
            if (!thinking.isEmpty()) {
                llmOut.put("thinking_excerpt", excerpt(thinking.toString()));
            }
            if (!text.isEmpty()) {
                llmOut.put("text", text.toString());
            }
            if (!toolUses.isEmpty()) {
                llmOut.put("tool_calls", toolUses.stream().map(tu -> Map.of(
                        "id", tu.id(), "tool", tu.name(), "input", toolInput(tu))).toList());
            }
            Map<String, Object> llmMeta = new LinkedHashMap<>();
            llmMeta.put("model", model);
            llmMeta.put("latency_ms", System.currentTimeMillis() - t0);
            llmMeta.put("input_tokens", response.usage().inputTokens());
            llmMeta.put("output_tokens", response.usage().outputTokens());
            llmMeta.put("stop_reason", response.stopReason().map(StopReason::toString).orElse(""));
            steps.add(step(steps.size() + 1, "llm", "大模型决策 · 第 " + round + " 轮",
                    Map.of("messages_appended", nextLlmInput), llmOut, llmMeta));

            history.add(response.toParam());

            if (toolUses.isEmpty()) {
                answer = text.toString();
                break;
            }

            // 执行工具，tool_result 回填为下一轮输入
            List<ContentBlockParam> resultBlocks = new ArrayList<>();
            List<Map<String, Object>> appended = new ArrayList<>();
            for (ToolUseBlock tu : toolUses) {
                toolCalls++;
                long t1 = System.currentTimeMillis();
                Map<String, Object> args = toolInput(tu);
                Map<String, Object> out = execTool(tu.name(), args, roleCode);
                steps.add(step(steps.size() + 1, "tool", "工具执行 · " + tu.name(),
                        Map.of("http", httpEquiv(tu.name(), args), "args", args),
                        out, Map.of("latency_ms", System.currentTimeMillis() - t1)));
                resultBlocks.add(ContentBlockParam.ofToolResult(ToolResultBlockParam.builder()
                        .toolUseId(tu.id())
                        .content(toJson(out))
                        .isError(out.containsKey("error"))
                        .build()));
                appended.add(Map.of("role", "user", "tool_result_for", tu.name(),
                        "content", "见上一步「工具执行 · " + tu.name() + "」的输出"));
            }
            history.add(MessageParam.builder().role(MessageParam.Role.USER)
                    .contentOfBlockParams(resultBlocks).build());
            nextLlmInput = appended;
        }

        return assembleResult(query, answer, systemPrompt, steps,
                "anthropic", llmCalls, toolCalls, totalIn, totalOut, begin);
    }

    private Map<String, Object> assembleResult(String query, String answer, String systemPrompt,
                                               List<Map<String, Object>> steps, String vendor,
                                               int llmCalls, int toolCalls,
                                               long totalIn, long totalOut, long begin) {
        if (answer == null) {
            answer = "（已达到最大执行轮数 " + maxRounds + "，未能收敛出最终回答；链路细节见下方步骤）";
        }
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("query", query);
        result.put("answer", answer);
        result.put("system_prompt", systemPrompt);
        result.put("steps", steps);
        Map<String, Object> meta = new LinkedHashMap<>();
        meta.put("provider", vendor);
        meta.put("model", model);
        meta.put("llm_calls", llmCalls);
        meta.put("tool_calls", toolCalls);
        meta.put("total_input_tokens", totalIn);
        meta.put("total_output_tokens", totalOut);
        meta.put("total_latency_ms", System.currentTimeMillis() - begin);
        result.put("meta", meta);
        log.info("查询体验完成 vendor={} llm_calls={} tool_calls={} in={} out={} latency={}ms",
                vendor, llmCalls, toolCalls, totalIn, totalOut, meta.get("total_latency_ms"));
        return result;
    }

    /** OpenAI 格式工具定义（与 Anthropic 版同一套工具，不同 wire 格式） */
    private List<Map<String, Object>> openAiTools() {
        return List.of(
                Map.of("type", "function", "function", Map.of(
                        "name", "search_object",
                        "description", "按业务叫法检索本体对象。任何简称、全名、行话都可以；返回 mode="
                                + "DIRECT(唯一命中)/CANDIDATES(多候选)/MISS(未命中) 和命中列表。",
                        "parameters", Map.of(
                                "type", "object",
                                "properties", Map.of("q", Map.of(
                                        "type", "string",
                                        "description", "对象的名称或叫法，只传名称本身，不要带人名或修饰词")),
                                "required", List.of("q")))),
                Map.of("type", "function", "function", Map.of(
                        "name", "get_object",
                        "description", "按对象类型和编号取对象详情：properties(治理后的字段值)、lineage(每个字段的"
                                + "来源与时效)、aliases(业务叫法)、links(关联对象编号，可用于继续取数)。",
                        "parameters", Map.of(
                                "type", "object",
                                "properties", Map.of(
                                        "object_type", Map.of("type", "string",
                                                "description", "对象类型 api_name，如 Customer"),
                                        "ontology_id", Map.of("type", "string",
                                                "description", "对象编号（ontology_id）")),
                                "required", List.of("object_type", "ontology_id")))));
    }

    /** OpenAI 工具入参是 JSON 字符串，解析失败时保底空 map（让模型下一轮看到错误重试） */
    private Map<String, Object> parseArgs(Object arguments) {
        if (arguments instanceof Map<?, ?> m) {
            return (Map<String, Object>) m;
        }
        try {
            return objectMapper.readValue(String.valueOf(arguments), new TypeReference<>() {
            });
        } catch (IOException e) {
            log.warn("工具入参解析失败: {}", arguments);
            return new LinkedHashMap<>();
        }
    }

    private long longOf(Object o) {
        return o instanceof Number n ? n.longValue() : 0;
    }

    // ---------- 工具定义与执行 ----------

    private Tool searchTool() {
        return Tool.builder()
                .name("search_object")
                .description("按业务叫法检索本体对象。任何简称、全名、行话都可以；返回 mode="
                        + "DIRECT(唯一命中)/CANDIDATES(多候选)/MISS(未命中) 和命中列表。")
                .inputSchema(Tool.InputSchema.builder()
                        .properties(Tool.InputSchema.Properties.builder()
                                .putAdditionalProperty("q", JsonValue.from(Map.of(
                                        "type", "string",
                                        "description", "对象的名称或叫法，只传名称本身，不要带人名或修饰词")))
                                .build())
                        .addRequired("q")
                        .build())
                .build();
    }

    private Tool getObjectTool() {
        return Tool.builder()
                .name("get_object")
                .description("按对象类型和编号取对象详情：properties(治理后的字段值)、lineage(每个字段的"
                        + "来源与时效)、aliases(业务叫法)、links(关联对象编号，可用于继续取数)。")
                .inputSchema(Tool.InputSchema.builder()
                        .properties(Tool.InputSchema.Properties.builder()
                                .putAdditionalProperty("object_type", JsonValue.from(Map.of(
                                        "type", "string",
                                        "description", "对象类型 api_name，如 Customer")))
                                .putAdditionalProperty("ontology_id", JsonValue.from(Map.of(
                                        "type", "string",
                                        "description", "对象编号（ontology_id）")))
                                .build())
                        .addRequired("object_type")
                        .addRequired("ontology_id")
                        .build())
                .build();
    }

    private Map<String, Object> execTool(String name, Map<String, Object> args, String roleCode) {
        try {
            return switch (name) {
                case "search_object" -> objectQueryService.search(String.valueOf(args.get("q")), roleCode);
                case "get_object" -> objectQueryService.agentView(
                        String.valueOf(args.get("object_type")), String.valueOf(args.get("ontology_id")), roleCode);
                default -> Map.of("error", "未知工具: " + name);
            };
        } catch (Exception e) {
            log.warn("查询体验工具执行失败 tool={} args={}: {}", name, args, e.getMessage());
            return Map.of("error", e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage());
        }
    }

    private String httpEquiv(String name, Map<String, Object> args) {
        if ("search_object".equals(name)) {
            return "GET /api/search?q=" + URLEncoder.encode(String.valueOf(args.get("q")), StandardCharsets.UTF_8);
        }
        if ("get_object".equals(name)) {
            return "GET /api/ontology/objects/" + args.get("object_type") + "/" + args.get("ontology_id");
        }
        return "";
    }

    private Map<String, Object> toolInput(ToolUseBlock tu) {
        return tu._input().convert(new TypeReference<Map<String, Object>>() {
        });
    }

    // ---------- prompt 拼装 ----------

    private String buildSystemPrompt() {
        String template;
        try (InputStream in = new DefaultResourceLoader().getResource(promptTemplatePath).getInputStream()) {
            template = new String(in.readAllBytes(), StandardCharsets.UTF_8);
        } catch (IOException e) {
            throw new BizException("prompt 模板加载失败: " + promptTemplatePath);
        }
        return template.replace("{{today}}", LocalDate.now().toString())
                .replace("{{ontology}}", ontologySummary());
    }

    /** 把已启用的本体模型压成给模型看的简表：对象、字段、可跳转的关联 */
    private String ontologySummary() {
        List<ObjectTypeDef> types = objectTypeRepo.findAll().stream()
                .filter(t -> "ACTIVE".equals(t.getStatus())).toList();
        if (types.isEmpty()) {
            return "（当前没有已启用的业务对象——先在「场景」或「AI 建模」里装入模型和数据）";
        }
        Map<Long, String> typeName = new LinkedHashMap<>();
        types.forEach(t -> typeName.put(t.getId(), t.getApiName()));
        StringBuilder sb = new StringBuilder();
        for (ObjectTypeDef t : types) {
            sb.append("- ").append(t.getApiName()).append("（").append(t.getDisplayName()).append("）");
            if (t.getDescription() != null && !t.getDescription().isBlank()) {
                sb.append("：").append(t.getDescription());
            }
            sb.append("\n  字段: ");
            List<PropertyDef> props = propertyRepo.findByObjectTypeIdOrderBySortOrderAscIdAsc(t.getId());
            sb.append(String.join("、", props.stream()
                    .map(p -> p.getApiName() + "(" + p.getDisplayName() + ")").toList()));
            List<LinkDef> links = linkRepo.findByFromObjectTypeId(t.getId());
            if (!links.isEmpty()) {
                sb.append("\n  关联: ").append(String.join("、", links.stream()
                        .map(l -> l.getApiName() + "(" + l.getDisplayName() + ") → "
                                + typeName.getOrDefault(l.getToObjectTypeId(), "?")).toList()));
            }
            sb.append('\n');
        }
        return sb.toString();
    }

    // ---------- 小工具 ----------

    private Map<String, Object> step(int seq, String kind, String title,
                                     Object input, Object output, Map<String, Object> meta) {
        Map<String, Object> s = new LinkedHashMap<>();
        s.put("seq", seq);
        s.put("kind", kind);
        s.put("title", title);
        s.put("input", input);
        s.put("output", output);
        s.put("meta", meta);
        return s;
    }

    private String toJson(Object o) {
        try {
            return objectMapper.writeValueAsString(o);
        } catch (IOException e) {
            return String.valueOf(o);
        }
    }

    private String excerpt(String s) {
        return s.length() > 600 ? s.substring(0, 600) + "…（截断）" : s;
    }
}
