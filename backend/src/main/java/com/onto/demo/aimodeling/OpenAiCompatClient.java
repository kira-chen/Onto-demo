package com.onto.demo.aimodeling;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.onto.demo.common.BizException;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * OpenAI 兼容 chat/completions 客户端（讯飞 MaaS 等）。
 * 鉴权：Authorization Bearer = <APIKey>:<APISecret>（讯飞控制台应用信息，冒号拼接）。
 * 韧性口径：退避重试（429/5xx/网络异常，最多 2 次）+ 优雅失败抛 BizException，由上层决定降级。
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class OpenAiCompatClient {

    private static final int MAX_ATTEMPTS = 3;
    private static final long[] BACKOFF_MS = {0, 1000, 3000};

    private final ObjectMapper objectMapper;

    @Value("${app.ai.base-url:}")
    private String baseUrl;

    @Value("${app.ai.api-key:}")
    private String apiKey;

    @Value("${app.ai.max-tokens:16000}")
    private long maxTokens;

    private final HttpClient http = HttpClient.newBuilder()
            .connectTimeout(Duration.ofSeconds(10))
            .build();

    /**
     * 单次 chat 调用。
     *
     * @param model    模型 ID（如 xopdeepseekv4flash）
     * @param messages OpenAI 格式消息列表（system/user/assistant/tool）
     * @param tools    OpenAI 格式工具定义，null/空 = 不带工具
     * @return {message: choices[0].message, usage: {...}, latency_ms, finish_reason}
     */
    public Map<String, Object> chat(String model, List<Map<String, Object>> messages,
                                    List<Map<String, Object>> tools) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("model", model);
        body.put("messages", messages);
        body.put("max_tokens", maxTokens);
        body.put("stream", false);
        if (tools != null && !tools.isEmpty()) {
            body.put("tools", tools);
            body.put("tool_choice", "auto");
        }
        String payload;
        try {
            payload = objectMapper.writeValueAsString(body);
        } catch (IOException e) {
            throw new BizException("请求序列化失败: " + e.getMessage());
        }

        long begin = System.currentTimeMillis();
        Exception last = null;
        for (int attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
            try {
                if (BACKOFF_MS[attempt - 1] > 0) {
                    Thread.sleep(BACKOFF_MS[attempt - 1]);
                }
                HttpRequest request = HttpRequest.newBuilder()
                        .uri(URI.create(baseUrl + "/chat/completions"))
                        .timeout(Duration.ofSeconds(180))
                        .header("Content-Type", "application/json")
                        .header("Authorization", "Bearer " + apiKey)
                        .POST(HttpRequest.BodyPublishers.ofString(payload))
                        .build();
                HttpResponse<String> resp = http.send(request, HttpResponse.BodyHandlers.ofString());
                if (resp.statusCode() == 429 || resp.statusCode() >= 500) {
                    last = new BizException("HTTP " + resp.statusCode() + ": " + excerpt(resp.body()));
                    log.warn("LLM 调用可重试失败 vendor=iflytek model={} attempt={} status={}",
                            model, attempt, resp.statusCode());
                    continue;
                }
                if (resp.statusCode() != 200) {
                    throw new BizException("AI 调用失败 HTTP " + resp.statusCode() + ": " + excerpt(resp.body()));
                }
                return parse(resp.body(), model, begin);
            } catch (IOException e) {
                last = e;
                log.warn("LLM 调用网络异常 vendor=iflytek model={} attempt={}: {}", model, attempt, e.getMessage());
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new BizException("AI 调用被中断");
            }
        }
        log.error("LLM 调用失败（重试耗尽） vendor=iflytek model={} latency={}ms",
                model, System.currentTimeMillis() - begin, last);
        throw new BizException("AI 调用失败: " + (last == null ? "未知错误" : last.getMessage()));
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> parse(String respBody, String model, long begin) {
        Map<String, Object> parsed;
        try {
            parsed = objectMapper.readValue(respBody, new TypeReference<>() {
            });
        } catch (IOException e) {
            throw new BizException("AI 响应解析失败: " + excerpt(respBody));
        }
        List<Map<String, Object>> choices = (List<Map<String, Object>>) (List<?>) asListOfMap(parsed.get("choices"));
        if (choices == null || choices.isEmpty()) {
            throw new BizException("AI 响应缺少 choices: " + excerpt(respBody));
        }
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("message", choices.get(0).get("message"));
        result.put("finish_reason", choices.get(0).get("finish_reason"));
        result.put("usage", parsed.getOrDefault("usage", Map.of()));
        result.put("latency_ms", System.currentTimeMillis() - begin);
        long latency = (long) result.get("latency_ms");
        Map<String, Object> usage = (Map<String, Object>) result.get("usage");
        log.info("LLM 调用完成 vendor=iflytek model={} latency={}ms in={} out={}",
                model, latency, usage.get("prompt_tokens"), usage.get("completion_tokens"));
        return result;
    }

    @SuppressWarnings("unchecked")
    private List<Map<String, Object>> asListOfMap(Object o) {
        return o instanceof List ? (List<Map<String, Object>>) o : null;
    }

    private String excerpt(String s) {
        if (s == null) {
            return "";
        }
        return s.length() > 300 ? s.substring(0, 300) + "…" : s;
    }
}
