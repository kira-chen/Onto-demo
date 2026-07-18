package com.onto.demo.aimodeling;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.onto.demo.common.BizException;
import com.onto.demo.entity.ModelDraft;
import com.onto.demo.repository.ModelDraftRepository;
import com.onto.demo.scenario.ScenarioService;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.io.DefaultResourceLoader;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import static com.onto.demo.scenario.ScenarioStore.asList;
import static com.onto.demo.scenario.ScenarioStore.str;

/**
 * AI 建模工作区（独立模块，后续可按用户角色单独开放）：
 * 上传多系统数据样例 → AI 生成模型草稿（含假设清单）→ 人工修改 → 一键发布为业务对象。
 * 发布复用场景包导入通道（校验兜底、失败整体回滚）。
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class AiModelingService {

    private final ModelDraftRepository draftRepo;
    private final LlmClient llmClient;
    private final HeuristicModeler heuristicModeler;
    private final ScenarioService scenarioService;
    private final ObjectMapper objectMapper;

    @Value("${app.ai.prompt-template:classpath:prompts/ai-modeling-prompt.md}")
    private String promptTemplatePath;

    @Value("${app.ai.fallback-heuristic:true}")
    private boolean fallbackHeuristic;

    // ---------- 草稿 CRUD ----------

    public List<Map<String, Object>> list() {
        List<Map<String, Object>> result = new ArrayList<>();
        for (ModelDraft d : draftRepo.findAllByOrderByUpdatedAtDesc()) {
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("id", d.getId());
            row.put("name", d.getName());
            row.put("status", d.getStatus());
            row.put("object_types", d.getDraft() == null ? 0 : asList(d.getDraft().get("object_types")).size());
            row.put("updated_at", d.getUpdatedAt());
            result.add(row);
        }
        return result;
    }

    public ModelDraft create(String name) {
        ModelDraft d = new ModelDraft();
        d.setName(name == null || name.isBlank() ? "未命名建模" : name);
        return draftRepo.save(d);
    }

    public ModelDraft get(Long id) {
        return draftRepo.findById(id).orElseThrow(() -> new BizException("草稿不存在: " + id));
    }

    public ModelDraft update(Long id, Map<String, Object> patch) {
        ModelDraft d = get(id);
        if (patch.get("name") != null) {
            d.setName(String.valueOf(patch.get("name")));
        }
        if (patch.containsKey("materials")) {
            d.setMaterials(cast(patch.get("materials")));
        }
        if (patch.containsKey("draft")) {
            d.setDraft(cast(patch.get("draft")));
        }
        d.setUpdatedAt(OffsetDateTime.now());
        return draftRepo.save(d);
    }

    public void delete(Long id) {
        draftRepo.deleteById(id);
    }

    // ---------- AI 生成 ----------

    /** 用草稿里保存的材料生成模型草稿；LLM 不可用时按配置降级为规则引擎 */
    public ModelDraft generate(Long id) {
        ModelDraft d = get(id);
        Map<String, Object> materials = d.getMaterials();
        validateMaterials(materials);
        String scenarioCode = "ai-" + id;

        Map<String, Object> output;
        Map<String, Object> meta;
        if (llmClient.ready()) {
            try {
                LlmClient.LlmResult r = llmClient.complete(buildPrompt(materials));
                output = parseModelJson(r.text());
                meta = new LinkedHashMap<>(r.meta());
                meta.put("degraded", false);
            } catch (BizException e) {
                if (!fallbackHeuristic) {
                    throw e;
                }
                log.warn("LLM 生成失败，降级为规则引擎: {}", e.getMessage());
                output = heuristicModeler.generate(materials, scenarioCode);
                meta = Map.of("provider", "heuristic-fallback", "degraded", true, "llm_error", e.getMessage());
            }
        } else if ("mock".equals(llmClient.getProvider()) || fallbackHeuristic) {
            output = heuristicModeler.generate(materials, scenarioCode);
            meta = Map.of("provider", "heuristic", "degraded", true,
                    "note", "AI 未配置，使用规则引擎生成初稿");
        } else {
            throw new BizException("AI 服务未配置。请在 backend/config/application-local.yml 配置 app.ai（参考 .example），或开启规则引擎模式");
        }

        Map<String, Object> scenario = cast(output.get("scenario"));
        if (scenario == null || asList(scenario.get("object_types")).isEmpty()) {
            throw new BizException("生成结果不含业务对象，请检查材料是否完整");
        }
        scenario.put("code", scenarioCode);
        d.setDraft(scenario);
        d.setAssumptions(asList(output.get("assumptions")).stream().map(String::valueOf).toList());
        d.setGenerationMeta(meta);
        d.setUpdatedAt(OffsetDateTime.now());
        return draftRepo.save(d);
    }

    // ---------- 发布 ----------

    /** 把草稿（注入材料里的记录后）经场景包通道配入系统并启用 */
    @SuppressWarnings("unchecked")
    public Map<String, Object> publish(Long id) {
        ModelDraft d = get(id);
        if (d.getDraft() == null) {
            throw new BizException("草稿还没有模型内容，先生成或手工编辑");
        }
        validateMaterials(d.getMaterials());

        // 深拷贝草稿并注入 records（材料是数据的唯一来源，草稿只描述结构）
        Map<String, Object> scenario;
        try {
            scenario = objectMapper.readValue(objectMapper.writeValueAsString(d.getDraft()),
                    new TypeReference<>() {
                    });
        } catch (IOException e) {
            throw new BizException("草稿序列化失败: " + e.getMessage());
        }
        Map<String, Map<String, List<Map<String, Object>>>> recordIndex = indexRecords(d.getMaterials());
        for (Object ssObj : asList(scenario.get("source_systems"))) {
            Map<String, Object> ss = (Map<String, Object>) ssObj;
            String sysCode = str(ss.get("code"));
            for (Object collObj : asList(ss.get("collections"))) {
                Map<String, Object> coll = (Map<String, Object>) collObj;
                List<Map<String, Object>> records = recordIndex
                        .getOrDefault(sysCode, Map.of())
                        .get(str(coll.get("name")));
                if (records == null) {
                    throw new BizException("材料里找不到 " + sysCode + "/" + coll.get("name")
                            + " 的数据记录，无法发布");
                }
                coll.put("records", records);
            }
        }

        Map<String, Object> result = scenarioService.importJson(scenario);
        d.setStatus("PUBLISHED");
        d.setUpdatedAt(OffsetDateTime.now());
        draftRepo.save(d);
        return result;
    }

    public Map<String, Object> status() {
        Map<String, Object> s = new LinkedHashMap<>();
        s.put("provider", llmClient.getProvider());
        s.put("ai_ready", llmClient.ready());
        s.put("fallback_heuristic", fallbackHeuristic);
        return s;
    }

    // ---------- 内部 ----------

    private void validateMaterials(Map<String, Object> materials) {
        if (materials == null || asList(materials.get("systems")).isEmpty()) {
            throw new BizException("材料不完整：至少要有一个业务系统和它的数据样例");
        }
        for (Object sysObj : asList(materials.get("systems"))) {
            Map<String, Object> sys = cast(sysObj);
            if (str(sys.get("code")) == null) {
                throw new BizException("每个业务系统都要有英文代号（code）");
            }
            for (Object collObj : asList(sys.get("collections"))) {
                Map<String, Object> coll = cast(collObj);
                if (str(coll.get("name")) == null || str(coll.get("key_field")) == null
                        || asList(coll.get("records")).isEmpty()) {
                    throw new BizException("系统 " + sys.get("code")
                            + " 的数据表要有表名、记录编号字段和至少一条样例数据");
                }
            }
        }
    }

    private String buildPrompt(Map<String, Object> materials) {
        String template;
        try (InputStream in = new DefaultResourceLoader().getResource(promptTemplatePath).getInputStream()) {
            template = new String(in.readAllBytes(), StandardCharsets.UTF_8);
        } catch (IOException e) {
            throw new BizException("prompt 模板加载失败: " + promptTemplatePath);
        }
        try {
            return template + "\n" + objectMapper.writerWithDefaultPrettyPrinter().writeValueAsString(materials);
        } catch (IOException e) {
            throw new BizException("材料序列化失败: " + e.getMessage());
        }
    }

    /** 解析 LLM 输出：容忍 markdown 代码块包裹 */
    private Map<String, Object> parseModelJson(String text) {
        String s = text.strip();
        if (s.startsWith("```")) {
            int firstNewline = s.indexOf('\n');
            int lastFence = s.lastIndexOf("```");
            if (firstNewline > 0 && lastFence > firstNewline) {
                s = s.substring(firstNewline + 1, lastFence).strip();
            }
        }
        int brace = s.indexOf('{');
        if (brace > 0) {
            s = s.substring(brace);
        }
        try {
            return objectMapper.readValue(s, new TypeReference<>() {
            });
        } catch (IOException e) {
            log.error("LLM 输出不是合法 JSON：{}", text.length() > 500 ? text.substring(0, 500) : text);
            throw new BizException("AI 返回的内容无法解析为模型 JSON，请重试一次");
        }
    }

    @SuppressWarnings("unchecked")
    private Map<String, Map<String, List<Map<String, Object>>>> indexRecords(Map<String, Object> materials) {
        Map<String, Map<String, List<Map<String, Object>>>> index = new LinkedHashMap<>();
        for (Object sysObj : asList(materials.get("systems"))) {
            Map<String, Object> sys = cast(sysObj);
            Map<String, List<Map<String, Object>>> colls = new LinkedHashMap<>();
            for (Object collObj : asList(sys.get("collections"))) {
                Map<String, Object> coll = cast(collObj);
                colls.put(str(coll.get("name")),
                        (List<Map<String, Object>>) (List<?>) asList(coll.get("records")));
            }
            index.put(str(sys.get("code")), colls);
        }
        return index;
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> cast(Object o) {
        return o instanceof Map ? (Map<String, Object>) o : null;
    }
}
