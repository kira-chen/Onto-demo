package com.onto.demo.aimodeling;

import com.anthropic.client.AnthropicClient;
import com.anthropic.client.okhttp.AnthropicOkHttpClient;
import com.anthropic.models.messages.Message;
import com.anthropic.models.messages.MessageCreateParams;
import com.anthropic.models.messages.ThinkingConfigAdaptive;
import com.onto.demo.common.BizException;
import lombok.Getter;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 大模型调用客户端：iflytek=讯飞 MaaS（OpenAI 兼容 HTTP），anthropic=官方 Java SDK。
 * 按项目 AI 调用规范：模型 ID/参数/prompt 模板配置化；退避重试内建；
 * 埋点（vendor/模型/耗时/token 用量）随结果返回并记日志。
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class LlmClient {

    private final OpenAiCompatClient openAiCompatClient;

    @Getter
    @Value("${app.ai.provider:none}")
    private String provider;

    @Getter
    @Value("${app.ai.model:xopdeepseekv4flash}")
    private String model;

    @Value("${app.ai.max-tokens:16000}")
    private long maxTokens;

    @Value("${app.ai.api-key:}")
    private String apiKey;

    public record LlmResult(String text, Map<String, Object> meta) {
    }

    public boolean ready() {
        return ("anthropic".equals(provider) || "iflytek".equals(provider))
                && apiKey != null && !apiKey.isBlank();
    }

    /** 单轮补全。失败抛 BizException，由上层决定是否走 fallback。 */
    public LlmResult complete(String prompt) {
        if (!ready()) {
            throw new BizException("AI 服务未配置（app.ai.provider/api-key），请配置或使用规则引擎模式");
        }
        if ("iflytek".equals(provider)) {
            return completeIflytek(prompt);
        }
        long begin = System.currentTimeMillis();
        try {
            AnthropicClient client = AnthropicOkHttpClient.builder().apiKey(apiKey).build();
            MessageCreateParams params = MessageCreateParams.builder()
                    .model(model)
                    .maxTokens(maxTokens)
                    .thinking(ThinkingConfigAdaptive.builder().build())
                    .addUserMessage(prompt)
                    .build();
            Message response = client.messages().create(params);
            StringBuilder text = new StringBuilder();
            response.content().forEach(block -> block.text().ifPresent(t -> text.append(t.text())));

            Map<String, Object> meta = new LinkedHashMap<>();
            meta.put("provider", "anthropic");
            meta.put("model", model);
            meta.put("latency_ms", System.currentTimeMillis() - begin);
            meta.put("input_tokens", response.usage().inputTokens());
            meta.put("output_tokens", response.usage().outputTokens());
            meta.put("stop_reason", String.valueOf(response.stopReason()));
            log.info("LLM 调用完成 vendor=anthropic model={} latency={}ms in={} out={}",
                    model, meta.get("latency_ms"), meta.get("input_tokens"), meta.get("output_tokens"));
            return new LlmResult(text.toString(), meta);
        } catch (BizException e) {
            throw e;
        } catch (Exception e) {
            log.error("LLM 调用失败 vendor=anthropic model={} latency={}ms",
                    model, System.currentTimeMillis() - begin, e);
            throw new BizException("AI 调用失败: " + e.getMessage());
        }
    }

    /** 讯飞 MaaS（OpenAI 兼容）单轮补全 */
    @SuppressWarnings("unchecked")
    private LlmResult completeIflytek(String prompt) {
        Map<String, Object> r = openAiCompatClient.chat(model,
                List.of(Map.of("role", "user", "content", prompt)), null);
        Map<String, Object> message = (Map<String, Object>) r.get("message");
        String text = message == null || message.get("content") == null
                ? "" : String.valueOf(message.get("content"));
        Map<String, Object> usage = (Map<String, Object>) r.getOrDefault("usage", Map.of());
        Map<String, Object> meta = new LinkedHashMap<>();
        meta.put("provider", "iflytek");
        meta.put("model", model);
        meta.put("latency_ms", r.get("latency_ms"));
        meta.put("input_tokens", usage.get("prompt_tokens"));
        meta.put("output_tokens", usage.get("completion_tokens"));
        meta.put("stop_reason", String.valueOf(r.get("finish_reason")));
        return new LlmResult(text, meta);
    }
}
