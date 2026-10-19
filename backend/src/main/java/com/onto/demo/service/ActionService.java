package com.onto.demo.service;

import com.onto.demo.common.BizException;
import com.onto.demo.entity.ActionTypeDef;
import com.onto.demo.entity.ObjectTypeDef;
import com.onto.demo.entity.OntObject;
import com.onto.demo.entity.OntologyEdit;
import com.onto.demo.entity.PropertyDef;
import com.onto.demo.repository.ActionTypeDefRepository;
import com.onto.demo.repository.ObjectTypeDefRepository;
import com.onto.demo.repository.OntObjectRepository;
import com.onto.demo.repository.OntologyEditRepository;
import com.onto.demo.repository.PropertyDefRepository;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 动作层执行引擎（动力层起步）。
 *
 * <p>把「对本体对象做一件事」收敛成统一流程：取目标对象 → 前置校验 → 施加副作用 → 落审计 →
 * （可配置的）回写源系统。每一步都有统一抓手，这正是「动作是唯一写入口」的价值——审计、校验、
 * 未来的模拟与 AI 调用都挂在这一条路径上。
 *
 * <p>目标可以是单个 ontology_id、一批 id，或一个 {@link ObjectSetService} 求解出的对象集——
 * 对象集作为动作入参，就是语义层「通用货币」在动力层的兑现。
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class ActionService {

    private final ActionTypeDefRepository actionRepo;
    private final ObjectTypeDefRepository objectTypeRepo;
    private final PropertyDefRepository propertyRepo;
    private final OntObjectRepository objectRepo;
    private final OntologyEditRepository editRepo;
    private final ObjectSetService objectSetService;

    // ---------- 查询 ----------

    public List<Map<String, Object>> list(String objectTypeApiName) {
        List<ActionTypeDef> defs;
        if (objectTypeApiName == null || objectTypeApiName.isBlank()) {
            defs = actionRepo.findAll();
        } else {
            ObjectTypeDef type = objectTypeRepo.findByApiName(objectTypeApiName)
                    .orElseThrow(() -> new BizException("对象类型不存在: " + objectTypeApiName));
            defs = actionRepo.findByObjectTypeIdOrderByIdAsc(type.getId());
        }
        return defs.stream().map(this::describe).toList();
    }

    public Map<String, Object> describe(ActionTypeDef d) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("api_name", d.getApiName());
        m.put("display_name", d.getDisplayName());
        objectTypeRepo.findById(d.getObjectTypeId()).ifPresent(t -> {
            m.put("object_type", t.getApiName());
            m.put("object_type_display", t.getDisplayName());
        });
        m.put("description", d.getDescription());
        m.put("params", d.getParams());
        m.put("rules", d.getRules());
        m.put("effect", d.getEffect());
        m.put("status", d.getStatus());
        return m;
    }

    public List<Map<String, Object>> editsOf(String typeApiName, String ontologyId) {
        ObjectTypeDef type = objectTypeRepo.findByApiName(typeApiName)
                .orElseThrow(() -> new BizException("对象类型不存在: " + typeApiName));
        return editRepo.findByObjectTypeIdAndOntologyIdOrderByCreatedAtDesc(type.getId(), ontologyId)
                .stream().map(this::editView).toList();
    }

    // ---------- 执行 ----------

    /**
     * 执行动作。
     *
     * @param targets   目标对象 ontology_id 列表（与 objectSet 二选一，都给则合并）
     * @param objectSet 对象集定义（可选），求解出的对象须与动作绑定的类型一致
     */
    @Transactional
    public Map<String, Object> apply(String actionApiName, List<String> targets,
                                     Map<String, Object> objectSet, Map<String, Object> params, String performedBy) {
        ActionTypeDef def = actionRepo.findByApiName(actionApiName)
                .orElseThrow(() -> new BizException("动作不存在: " + actionApiName));
        if (!"ACTIVE".equals(def.getStatus())) {
            throw new BizException("动作已停用: " + actionApiName);
        }
        ObjectTypeDef type = objectTypeRepo.findById(def.getObjectTypeId())
                .orElseThrow(() -> new BizException("动作绑定的对象类型不存在"));

        List<String> ids = new ArrayList<>();
        if (targets != null) {
            ids.addAll(targets);
        }
        if (objectSet != null && !objectSet.isEmpty()) {
            ObjectSetService.ResolvedSet set = objectSetService.resolve(objectSet);
            if (!set.type().getId().equals(type.getId())) {
                throw new BizException("对象集类型 " + set.type().getApiName()
                        + " 与动作绑定的 " + type.getApiName() + " 不一致");
            }
            ids.addAll(set.ontologyIds());
        }
        if (ids.isEmpty()) {
            throw new BizException("没有指定动作作用的对象（targets 或 object_set 至少给一个）");
        }

        validateParamsPresent(def, params);

        List<Map<String, Object>> results = new ArrayList<>();
        int ok = 0;
        for (String id : ids.stream().distinct().toList()) {
            Map<String, Object> r = applyToOne(def, type, id, params, performedBy);
            if (Boolean.TRUE.equals(r.get("ok"))) {
                ok++;
            }
            results.add(r);
        }
        Map<String, Object> summary = new LinkedHashMap<>();
        summary.put("action", actionApiName);
        summary.put("total", results.size());
        summary.put("succeeded", ok);
        summary.put("failed", results.size() - ok);
        summary.put("results", results);
        return summary;
    }

    private Map<String, Object> applyToOne(ActionTypeDef def, ObjectTypeDef type, String ontologyId,
                                           Map<String, Object> params, String performedBy) {
        Map<String, Object> r = new LinkedHashMap<>();
        r.put("ontology_id", ontologyId);
        OntObject obj = objectRepo.findByObjectTypeIdAndOntologyId(type.getId(), ontologyId).orElse(null);
        if (obj == null) {
            r.put("ok", false);
            r.put("error", "对象不存在: " + ontologyId);
            return r;
        }

        // 1. 前置校验：规则不通过则整条动作对该对象失败（不产生编辑、不留痕）
        String violation = firstViolation(def, obj.getProps(), params);
        if (violation != null) {
            r.put("ok", false);
            r.put("error", violation);
            return r;
        }

        // 2. 施加副作用（当前仅 SET_PROPERTY）+ 计算前后快照
        Map<String, Object> effect = def.getEffect();
        String effType = effect == null ? null : String.valueOf(effect.get("type"));
        if (!"SET_PROPERTY".equals(effType)) {
            r.put("ok", false);
            r.put("error", "暂不支持的副作用类型: " + effType);
            return r;
        }
        Map<String, Object> before = new LinkedHashMap<>();
        Map<String, Object> after = new LinkedHashMap<>();
        List<PropertyDef> touched = new ArrayList<>();
        for (Object aObj : asList(effect.get("assignments"))) {
            Map<String, Object> a = asMap(aObj);
            String prop = String.valueOf(a.get("prop"));
            PropertyDef pd = propertyRepo.findByObjectTypeIdAndApiName(type.getId(), prop)
                    .orElseThrow(() -> new BizException("动作要写的属性不存在: " + prop));
            Object newVal = params.get(String.valueOf(a.get("from_param")));
            before.put(prop, obj.getProps().get(prop));
            obj.getProps().put(prop, newVal);
            after.put(prop, newVal);
            touched.add(pd);
        }
        objectRepo.save(obj);

        // 3. 回写源系统（可配置能力，非常开）：demo 的 mock 源只读，此处内建路径但优雅降级为「仅记录意图」
        Map<String, Object> writeback = writeBack(def, touched, ontologyId, after);

        // 4. 审计留痕
        OntologyEdit edit = new OntologyEdit();
        edit.setActionTypeId(def.getId());
        edit.setActionApiName(def.getApiName());
        edit.setObjectTypeId(type.getId());
        edit.setOntologyId(ontologyId);
        edit.setParams(params);
        edit.setBefore(before);
        edit.setAfter(after);
        edit.setWriteback(writeback);
        edit.setPerformedBy(performedBy);
        editRepo.save(edit);

        r.put("ok", true);
        r.put("before", before);
        r.put("after", after);
        r.put("writeback", writeback);
        r.put("edit_id", edit.getId());
        return r;
    }

    /**
     * 回写口径（对齐 CLAUDE.md 的 fallback 铁律：能力内建、路径存在且可配置，非运行时强制常开）。
     * effect.writeback=true 且目标属性带 writeClass 时启用；demo 的 mock 源只读，故实际写回优雅降级为记录意图。
     */
    private Map<String, Object> writeBack(ActionTypeDef def, List<PropertyDef> touched,
                                          String ontologyId, Map<String, Object> after) {
        Map<String, Object> wb = new LinkedHashMap<>();
        boolean enabled = def.getEffect() != null && Boolean.TRUE.equals(def.getEffect().get("writeback"));
        List<String> writable = touched.stream()
                .filter(p -> p.getWriteClass() != null && !p.getWriteClass().isBlank())
                .map(PropertyDef::getApiName).toList();
        if (!enabled || writable.isEmpty()) {
            wb.put("attempted", false);
            wb.put("detail", enabled ? "无带 writeClass 的可回写属性" : "该动作未开启回写");
            return wb;
        }
        // 生产形态：按 writeClass 调用源系统写接口。demo mock 源只读，故此处不做真实写，仅留痕。
        wb.put("attempted", true);
        wb.put("ok", false);
        wb.put("props", writable);
        wb.put("detail", "回写路径已内建并按 writeClass 定向；demo mock 源只读，未实际写回（生产接入源写接口后即闭环）");
        log.info("动作 {} 对 {} 的回写意图：属性 {} → 源系统（demo 未实际写）", def.getApiName(), ontologyId, writable);
        return wb;
    }

    // ---------- 校验 ----------

    private void validateParamsPresent(ActionTypeDef def, Map<String, Object> params) {
        for (Object pObj : asList(def.getParams())) {
            Map<String, Object> p = asMap(pObj);
            boolean required = Boolean.TRUE.equals(p.get("required"));
            String name = String.valueOf(p.get("name"));
            Object v = params == null ? null : params.get(name);
            if (required && (v == null || String.valueOf(v).isBlank())) {
                throw new BizException("缺少必填参数「" + p.getOrDefault("label", name) + "」");
            }
        }
    }

    /** 逐条评估前置规则，返回第一条不通过的提示；全通过返回 null */
    private String firstViolation(ActionTypeDef def, Map<String, Object> props, Map<String, Object> params) {
        for (Object rObj : asList(def.getRules())) {
            Map<String, Object> rule = asMap(rObj);
            Object left = operand(String.valueOf(rule.get("left")), props, params);
            Object right = operand(String.valueOf(rule.get("right")), props, params);
            String op = String.valueOf(rule.get("op"));
            if (!compare(left, op, right)) {
                return String.valueOf(rule.getOrDefault("message", "未通过校验规则: " + op));
            }
        }
        return null;
    }

    /** 操作数取值：param:xxx 取入参、prop:xxx 取对象属性，其余按字面量 */
    private Object operand(String ref, Map<String, Object> props, Map<String, Object> params) {
        if (ref == null) {
            return null;
        }
        if (ref.startsWith("param:")) {
            return params == null ? null : params.get(ref.substring(6));
        }
        if (ref.startsWith("prop:")) {
            return props.get(ref.substring(5));
        }
        return ref;
    }

    /** 数值可比时按 BigDecimal，否则按字符串（ISO 日期字典序即时间序） */
    private boolean compare(Object left, String op, Object right) {
        BigDecimal ln = num(left);
        BigDecimal rn = num(right);
        int c;
        if (ln != null && rn != null) {
            c = ln.compareTo(rn);
        } else {
            c = String.valueOf(left).compareTo(String.valueOf(right));
        }
        return switch (op) {
            case "eq" -> java.util.Objects.equals(String.valueOf(left), String.valueOf(right));
            case "ne" -> !java.util.Objects.equals(String.valueOf(left), String.valueOf(right));
            case "gt" -> c > 0;
            case "gte" -> c >= 0;
            case "lt" -> c < 0;
            case "lte" -> c <= 0;
            default -> throw new BizException("未知规则操作: " + op);
        };
    }

    private BigDecimal num(Object v) {
        if (v == null) {
            return null;
        }
        try {
            return new BigDecimal(String.valueOf(v));
        } catch (NumberFormatException e) {
            return null;
        }
    }

    private Map<String, Object> editView(OntologyEdit e) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("id", e.getId());
        m.put("action", e.getActionApiName());
        m.put("ontology_id", e.getOntologyId());
        m.put("params", e.getParams());
        m.put("before", e.getBefore());
        m.put("after", e.getAfter());
        m.put("writeback", e.getWriteback());
        m.put("performed_by", e.getPerformedBy());
        m.put("created_at", e.getCreatedAt());
        return m;
    }

    @SuppressWarnings("unchecked")
    private List<Object> asList(Object v) {
        return v instanceof List<?> l ? (List<Object>) l : List.of();
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> asMap(Object v) {
        return v instanceof Map<?, ?> m ? (Map<String, Object>) m : Map.of();
    }
}
