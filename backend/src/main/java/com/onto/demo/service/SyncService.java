package com.onto.demo.service;

import com.onto.demo.common.BizException;
import com.onto.demo.entity.AliasCandidate;
import com.onto.demo.entity.DqAlert;
import com.onto.demo.entity.EntityAlias;
import com.onto.demo.entity.ObjectTypeDef;
import com.onto.demo.entity.OntObject;
import com.onto.demo.entity.PropertyDef;
import com.onto.demo.entity.SourceSystem;
import com.onto.demo.entity.SyncRun;
import com.onto.demo.entity.SyncTask;
import com.onto.demo.mock.MockDataService;
import com.onto.demo.repository.AliasCandidateRepository;
import com.onto.demo.repository.DqAlertRepository;
import com.onto.demo.repository.EntityAliasRepository;
import com.onto.demo.repository.ObjectTypeDefRepository;
import com.onto.demo.repository.OntObjectRepository;
import com.onto.demo.repository.PropertyDefRepository;
import com.onto.demo.repository.SourceSystemRepository;
import com.onto.demo.repository.SyncRunRepository;
import com.onto.demo.repository.SyncTaskRepository;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.scheduling.support.CronExpression;
import org.springframework.stereotype.Service;

import java.math.BigDecimal;
import java.security.SecureRandom;
import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 同步引擎：拉取 mock 源 → 身份归户 → 物化落库 → 未归户转候选 → DQ 告警。
 * run.stats 五计数与设计文档 D9 对应。
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class SyncService {

    private static final SecureRandom RANDOM = new SecureRandom();
    private static final String MINT_CHARS = "abcdefghjkmnpqrstuvwxyz23456789";

    private final SyncTaskRepository taskRepo;
    private final SyncRunRepository runRepo;
    private final ObjectTypeDefRepository objectTypeRepo;
    private final SourceSystemRepository sourceRepo;
    private final PropertyDefRepository propertyRepo;
    private final OntObjectRepository objectRepo;
    private final EntityAliasRepository aliasRepo;
    private final AliasCandidateRepository candidateRepo;
    private final DqAlertRepository dqRepo;
    private final MockDataService mockDataService;
    private final DeriveService deriveService;

    private static final class Counters {
        int fetched;
        int matched;
        int upserted;
        int unmatchedToCandidates;
        int dqAlerts;

        Map<String, Object> toMap() {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("fetched", fetched);
            m.put("matched", matched);
            m.put("upserted", upserted);
            m.put("unmatched_to_candidates", unmatchedToCandidates);
            m.put("dq_alerts", dqAlerts);
            return m;
        }
    }

    public SyncRun runTask(Long taskId) {
        SyncTask task = taskRepo.findById(taskId).orElseThrow(() -> new BizException("同步任务不存在: " + taskId));
        ObjectTypeDef type = objectTypeRepo.findById(task.getObjectTypeId())
                .orElseThrow(() -> new BizException("对象类型不存在"));
        SourceSystem source = sourceRepo.findById(task.getSourceSystemId())
                .orElseThrow(() -> new BizException("源系统不存在"));
        if (!"ACTIVE".equals(type.getStatus())) {
            throw new BizException("业务对象「" + type.getDisplayName() + "」还是草稿，先到「业务对象」页启用它再同步");
        }
        if ("DISABLED".equals(source.getStatus())) {
            throw new BizException("数据来源「" + source.getName() + "」已停用，恢复后才能同步");
        }

        SyncRun run = new SyncRun();
        run.setTaskId(taskId);
        run = runRepo.save(run);
        Counters c = new Counters();
        try {
            doRun(task, type, source, c);
            run.setStatus("SUCCESS");
            task.setLastWatermark(OffsetDateTime.now());
            taskRepo.save(task);
        } catch (Exception e) {
            log.error("同步任务 {} 失败", taskId, e);
            run.setStatus("FAILED");
            run.setErrorMsg(e.getMessage());
        }
        run.setStats(c.toMap());
        run.setFinishedAt(OffsetDateTime.now());
        return runRepo.save(run);
    }

    @SuppressWarnings("unchecked")
    private void doRun(SyncTask task, ObjectTypeDef type, SourceSystem source, Counters c) {
        Map<String, Object> cfg = task.getConfig();
        if (cfg == null || cfg.get("collection") == null || cfg.get("record_key_field") == null) {
            throw new BizException("同步任务缺少 config.collection / config.record_key_field");
        }
        String collection = String.valueOf(cfg.get("collection"));
        String recordKeyField = String.valueOf(cfg.get("record_key_field"));
        boolean authority = "BORROW".equals(type.getPkStrategy())
                && source.getId().equals(type.getPkSourceSystemId());
        Map<String, Object> identity = identityConfigOf(type, cfg);

        List<PropertyDef> allProps = propertyRepo.findByObjectTypeIdOrderBySortOrderAscIdAsc(type.getId());
        List<Map<String, Object>> records = mockDataService.records(source.getCode(), collection);

        for (Map<String, Object> record : records) {
            c.fetched++;
            String recordKey = String.valueOf(record.get(recordKeyField));

            // 1. 身份归户
            String ontologyId = aliasRepo
                    .findByObjectTypeIdAndAliasSystemAndAliasValue(type.getId(), source.getCode(), recordKey)
                    .map(EntityAlias::getOntologyId).orElse(null);
            if (ontologyId != null) {
                c.matched++;
            } else if (authority) {
                ontologyId = String.valueOf(record.get(type.getPkSourceField()));
                upsertAlias(type.getId(), ontologyId, source.getCode(), recordKey, BigDecimal.ONE, "AUTO:pk");
                c.matched++;
            } else if ("MINT".equals(type.getPkStrategy()) && Boolean.TRUE.equals(cfg.get("is_creator"))) {
                ontologyId = mint(type.getPkPrefix());
                upsertAlias(type.getId(), ontologyId, source.getCode(), recordKey, BigDecimal.ONE, "AUTO:mint");
                c.matched++;
            } else {
                ontologyId = tryStrongMatch(type, source, identity, record, recordKey);
                if (ontologyId != null) {
                    c.matched++;
                } else {
                    enqueueCandidate(type, source, identity, record, recordKey);
                    c.unmatchedToCandidates++;
                    continue;
                }
            }

            // 2. 物化落库 + DQ
            c.dqAlerts += applyRecordToObject(type, source, allProps, ontologyId, record);
            c.upserted++;

            // 3. 附加别名（如 CRM 简称/全名也进户口本）
            if (cfg.get("alias_fields") instanceof List<?> aliasFields) {
                for (Object afObj : aliasFields) {
                    Map<String, Object> af = (Map<String, Object>) afObj;
                    Object v = record.get(String.valueOf(af.get("field")));
                    if (v != null && !String.valueOf(v).isBlank()) {
                        upsertAlias(type.getId(), ontologyId, String.valueOf(af.get("alias_system")),
                                String.valueOf(v), BigDecimal.ONE, "AUTO:" + af.get("field"));
                    }
                }
            }
        }
    }

    /**
     * 归户策略取数：语义层（object_type_def.identity_config）优先，
     * 回落 sync_task.config.match 兼容 V5 之前的存量场景包。
     */
    @SuppressWarnings("unchecked")
    private Map<String, Object> identityConfigOf(ObjectTypeDef type, Map<String, Object> cfg) {
        if (type.getIdentityConfig() != null && !type.getIdentityConfig().isEmpty()) {
            return type.getIdentityConfig();
        }
        if (cfg.get("match") instanceof Map) {
            log.warn("对象类型 {} 的归户策略仍声明在同步任务 config.match 上（语义层旧位置）。"
                    + "请迁移到 object_type_def.identity_config —— 同一类型接多个源时任务级声明可能互相矛盾。",
                    type.getApiName());
            return (Map<String, Object>) cfg.get("match");
        }
        return Map.of();
    }

    /** 强证据匹配（如税号相等且唯一命中）→ 自动归户 */
    @SuppressWarnings("unchecked")
    private String tryStrongMatch(ObjectTypeDef type, SourceSystem source, Map<String, Object> match,
                                  Map<String, Object> record, String recordKey) {
        if (!(match.get("strong") instanceof List<?> strongRules)) {
            return null;
        }
        List<OntObject> objects = objectRepo.findByObjectTypeIdOrderByOntologyId(type.getId());
        for (Object ruleObj : strongRules) {
            Map<String, Object> rule = (Map<String, Object>) ruleObj;
            String prop = String.valueOf(rule.get("prop"));
            Object recordVal = record.get(String.valueOf(rule.get("field")));
            if (recordVal == null || String.valueOf(recordVal).isBlank()) {
                continue;
            }
            List<OntObject> hits = objects.stream()
                    .filter(o -> String.valueOf(recordVal).equals(String.valueOf(o.getProps().get(prop))))
                    .toList();
            if (hits.size() == 1) {
                String ontologyId = hits.get(0).getOntologyId();
                upsertAlias(type.getId(), ontologyId, source.getCode(), recordKey, BigDecimal.ONE,
                        "AUTO:" + rule.get("field"));
                return ontologyId;
            }
        }
        return null;
    }

    /** 模糊匹配出候选（或无候选）进待确认队列 */
    @SuppressWarnings("unchecked")
    private void enqueueCandidate(ObjectTypeDef type, SourceSystem source, Map<String, Object> match,
                                  Map<String, Object> record, String recordKey) {
        // 同一外部叫法已有 PENDING 候选则不重复入队
        if (candidateRepo.findByObjectTypeIdAndAliasSystemAndAliasValueAndStatus(
                type.getId(), source.getCode(), recordKey, "PENDING").isPresent()) {
            return;
        }
        Map<String, Object> fuzzy = match.get("fuzzy") instanceof Map ? (Map<String, Object>) match.get("fuzzy") : null;

        AliasCandidate cand = new AliasCandidate();
        cand.setObjectTypeId(type.getId());
        cand.setAliasSystem(source.getCode());
        cand.setAliasValue(recordKey);
        cand.setRawRecord(record);
        Map<String, Object> evidence = new LinkedHashMap<>();

        if (fuzzy != null) {
            String prop = String.valueOf(fuzzy.get("prop"));
            String field = String.valueOf(fuzzy.get("field"));
            double threshold = fuzzy.get("threshold") == null ? 0.6
                    : Double.parseDouble(String.valueOf(fuzzy.get("threshold")));
            String recordVal = String.valueOf(record.getOrDefault(field, ""));
            OntObject best = null;
            double bestSim = 0;
            for (OntObject o : objectRepo.findByObjectTypeIdOrderByOntologyId(type.getId())) {
                double sim = NameSimilarity.similarity(recordVal, String.valueOf(o.getProps().get(prop)));
                if (sim > bestSim) {
                    bestSim = sim;
                    best = o;
                }
            }
            evidence.put("match_field", field);
            evidence.put("record_value", recordVal);
            evidence.put("normalized", NameSimilarity.normalize(recordVal));
            if (best != null && bestSim >= threshold) {
                cand.setCandidateOntologyId(best.getOntologyId());
                cand.setScore(BigDecimal.valueOf(Math.round(bestSim * 100) / 100.0));
                evidence.put("name_sim", Math.round(bestSim * 100) / 100.0);
                evidence.put("candidate_value", best.getProps().get(prop));
            } else {
                evidence.put("name_sim", Math.round(bestSim * 100) / 100.0);
                evidence.put("note", "无达到阈值的候选，需人工指定归属或新建对象");
            }
            // 强证据未命中的原因也写进证据，工作台好解释"为什么没自动归户"
            if (match.get("strong") instanceof List<?> strongRules) {
                List<String> missed = new ArrayList<>();
                for (Object ruleObj : strongRules) {
                    Map<String, Object> rule = (Map<String, Object>) ruleObj;
                    Object v = record.get(String.valueOf(rule.get("field")));
                    missed.add(rule.get("field") + (v == null || String.valueOf(v).isBlank() ? "为空" : "未命中"));
                }
                evidence.put("strong_missed", missed);
            }
        }
        cand.setEvidence(evidence);
        candidateRepo.save(cand);
    }

    /**
     * 把一条源记录的物化属性合并进对象（含派生落库属性计算与 DQ 检查）。
     * 身份对齐裁决通过后也复用此方法立即补数。
     *
     * @return 本次新增 DQ 告警数
     */
    public int applyRecordToObject(ObjectTypeDef type, SourceSystem source, List<PropertyDef> allProps,
                                   String ontologyId, Map<String, Object> record) {
        int dqCount = 0;
        OntObject obj = objectRepo.findByObjectTypeIdAndOntologyId(type.getId(), ontologyId)
                .orElseGet(() -> {
                    OntObject o = new OntObject();
                    o.setObjectTypeId(type.getId());
                    o.setOntologyId(ontologyId);
                    return o;
                });
        Map<String, Object> props = new LinkedHashMap<>(obj.getProps() == null ? Map.of() : obj.getProps());

        for (PropertyDef p : allProps) {
            if (!"MATERIALIZED".equals(p.getMode()) || !source.getId().equals(p.getSourceSystemId())) {
                continue;
            }
            Object raw = record.get(p.getSourceField());
            if (raw == null) {
                if (Boolean.TRUE.equals(p.getIsRequired())
                        && openAlert(p.getId(), ontologyId, null, "REQUIRED_MISSING")) {
                    dqCount++;
                }
                continue;
            }
            // 按声明类型校验与格式归一：解析不了的不落库、转 TYPE_ERROR 工单
            ValueNormalizer.Result nr = ValueNormalizer.normalize(p, raw);
            if (nr.error() != null) {
                if (openAlert(p.getId(), ontologyId, String.valueOf(raw), "TYPE_ERROR")) {
                    dqCount++;
                }
                continue;
            }
            props.put(p.getApiName(), nr.value());
            // 值已合格：此前同字段同对象的类型/必填工单自动核销
            autoResolve(p.getId(), ontologyId);
            // 未知码值：不静默放行，在边界上变工单（翻译仍在读取层，补码表即时生效）
            if ("ENUM".equals(p.getDataType())) {
                PropertyTransforms.TransformResult tr = PropertyTransforms.display(p, nr.value());
                if (tr.unknownCode() && PropertyTransforms.alertOnUnknown(p)
                        && openAlert(p.getId(), ontologyId, String.valueOf(nr.value()), "UNKNOWN_ENUM")) {
                    dqCount++;
                }
            }
        }

        // 依赖全为已落库数值的派生属性，同步时算好落库
        for (PropertyDef p : allProps) {
            if (!"DERIVED".equals(p.getMode()) || p.getDeriveFormula() == null) {
                continue;
            }
            boolean depsReady = deriveService.dependencies(p.getDeriveFormula()).stream()
                    .allMatch(props::containsKey);
            if (depsReady) {
                try {
                    props.put(p.getApiName(), deriveService.evaluate(p.getDeriveFormula(), props));
                } catch (IllegalArgumentException e) {
                    log.warn("派生属性 {} 计算失败: {}", p.getApiName(), e.getMessage());
                }
            }
        }

        obj.setProps(props);
        obj.setSyncedAt(OffsetDateTime.now());
        objectRepo.save(obj);
        return dqCount;
    }

    /** @return true=新开告警；同一属性+对象+规则+原始值已有 OPEN 告警则不重复 */
    private boolean openAlert(Long propId, String ontologyId, String rawValue, String rule) {
        boolean exists = dqRepo.findByPropertyDefIdAndOntologyIdAndStatus(propId, ontologyId, "OPEN").stream()
                .anyMatch(a -> rule.equals(a.getRule()) && java.util.Objects.equals(a.getRawValue(), rawValue));
        if (exists) {
            return false;
        }
        DqAlert alert = new DqAlert();
        alert.setPropertyDefId(propId);
        alert.setOntologyId(ontologyId);
        alert.setRawValue(rawValue);
        alert.setRule(rule);
        dqRepo.save(alert);
        return true;
    }

    /** 同步拿到合格值后，自动核销该字段该对象此前的类型/必填工单（未知码值仍走人工核销通道） */
    private void autoResolve(Long propId, String ontologyId) {
        for (DqAlert a : dqRepo.findByPropertyDefIdAndOntologyIdAndStatus(propId, ontologyId, "OPEN")) {
            if ("TYPE_ERROR".equals(a.getRule()) || "REQUIRED_MISSING".equals(a.getRule())) {
                a.setStatus("RESOLVED");
                a.setResolvedAt(OffsetDateTime.now());
                dqRepo.save(a);
            }
        }
    }

    private void upsertAlias(Long objectTypeId, String ontologyId, String aliasSystem, String aliasValue,
                             BigDecimal confidence, String confirmedBy) {
        if (aliasRepo.findByObjectTypeIdAndAliasSystemAndAliasValue(objectTypeId, aliasSystem, aliasValue)
                .isPresent()) {
            return;
        }
        EntityAlias alias = new EntityAlias();
        alias.setObjectTypeId(objectTypeId);
        alias.setOntologyId(ontologyId);
        alias.setAliasSystem(aliasSystem);
        alias.setAliasValue(aliasValue);
        alias.setConfidence(confidence);
        alias.setConfirmedBy(confirmedBy);
        aliasRepo.save(alias);
    }

    private String mint(String prefix) {
        StringBuilder sb = new StringBuilder(prefix == null ? "x_" : prefix);
        for (int i = 0; i < 5; i++) {
            sb.append(MINT_CHARS.charAt(RANDOM.nextInt(MINT_CHARS.length())));
        }
        return sb.toString();
    }

    // ---------- 任务管理 ----------

    /** 任务列表（带对象类型/源系统显示名与最近一次运行摘要） */
    public List<Map<String, Object>> listTasks() {
        List<Map<String, Object>> result = new ArrayList<>();
        for (SyncTask t : taskRepo.findAll()) {
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("id", t.getId());
            row.put("object_type_id", t.getObjectTypeId());
            objectTypeRepo.findById(t.getObjectTypeId()).ifPresent(ot -> row.put("object_type",
                    Map.of("api_name", ot.getApiName(), "display_name", ot.getDisplayName(),
                            "status", ot.getStatus())));
            row.put("source_system_id", t.getSourceSystemId());
            sourceRepo.findById(t.getSourceSystemId()).ifPresent(s -> row.put("source_system",
                    Map.of("code", s.getCode(), "name", s.getName(), "status", s.getStatus())));
            row.put("cron_expr", t.getCronExpr());
            row.put("config", t.getConfig());
            row.put("last_watermark", t.getLastWatermark());
            row.put("enabled", t.getEnabled());
            List<SyncRun> runs = runRepo.findTop20ByTaskIdOrderByStartedAtDesc(t.getId());
            if (!runs.isEmpty()) {
                SyncRun last = runs.get(0);
                row.put("last_run", Map.of("id", last.getId(), "status", last.getStatus(),
                        "started_at", last.getStartedAt(),
                        "stats", last.getStats() == null ? Map.of() : last.getStats()));
            }
            result.add(row);
        }
        return result;
    }

    public SyncTask createTask(SyncTask t) {
        taskRepo.findByObjectTypeIdAndSourceSystemId(t.getObjectTypeId(), t.getSourceSystemId())
                .ifPresent(x -> {
                    throw new BizException("该对象类型 × 源系统的同步任务已存在");
                });
        return taskRepo.save(t);
    }

    public SyncTask updateTask(Long id, SyncTask patch) {
        SyncTask t = taskRepo.findById(id).orElseThrow(() -> new BizException("同步任务不存在: " + id));
        if (patch.getCronExpr() != null) {
            t.setCronExpr(patch.getCronExpr().isBlank() ? null : patch.getCronExpr());
        }
        if (patch.getConfig() != null) {
            t.setConfig(patch.getConfig());
        }
        if (patch.getEnabled() != null) {
            t.setEnabled(patch.getEnabled());
        }
        return taskRepo.save(t);
    }

    public List<SyncRun> listRuns(Long taskId) {
        return taskId == null ? runRepo.findTop50ByOrderByStartedAtDesc()
                : runRepo.findTop20ByTaskIdOrderByStartedAtDesc(taskId);
    }

    /** 简易调度：每 30 秒检查配置了 cron 的启用任务是否到点 */
    @org.springframework.scheduling.annotation.Scheduled(fixedDelay = 30_000)
    public void schedule() {
        for (SyncTask task : taskRepo.findByEnabledTrue()) {
            if (task.getCronExpr() == null || task.getCronExpr().isBlank()) {
                continue;
            }
            try {
                CronExpression cron = CronExpression.parse(task.getCronExpr());
                LocalDateTime base = task.getLastWatermark() == null
                        ? LocalDateTime.now().minusDays(1)
                        : task.getLastWatermark().toLocalDateTime();
                LocalDateTime next = cron.next(base);
                if (next != null && !next.isAfter(LocalDateTime.now())) {
                    log.info("定时触发同步任务 {}", task.getId());
                    runTask(task.getId());
                }
            } catch (Exception e) {
                log.warn("同步任务 {} cron 调度失败: {}", task.getId(), e.getMessage());
            }
        }
    }
}
