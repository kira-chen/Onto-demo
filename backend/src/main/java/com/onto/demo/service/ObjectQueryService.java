package com.onto.demo.service;

import com.onto.demo.common.BizException;
import com.onto.demo.entity.EntityAlias;
import com.onto.demo.entity.LinkDef;
import com.onto.demo.entity.ObjectTypeDef;
import com.onto.demo.entity.OntObject;
import com.onto.demo.entity.PropertyDef;
import com.onto.demo.repository.EntityAliasRepository;
import com.onto.demo.repository.LinkDefRepository;
import com.onto.demo.repository.ObjectTypeDefRepository;
import com.onto.demo.repository.OntObjectRepository;
import com.onto.demo.repository.PropertyDefRepository;
import com.onto.demo.repository.SourceSystemRepository;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * 对象浏览器：实例列表、对象 360°（来源徽章 + 别名 + 关系导航）、检索、agent 只读视图。
 */
@Service
@RequiredArgsConstructor
public class ObjectQueryService {

    private final ObjectTypeDefRepository objectTypeRepo;
    private final PropertyDefRepository propertyRepo;
    private final LinkDefRepository linkRepo;
    private final OntObjectRepository objectRepo;
    private final EntityAliasRepository aliasRepo;
    private final SourceSystemRepository sourceRepo;
    private final VirtualResolverService resolverService;
    private final DeriveService deriveService;

    private ObjectTypeDef typeByApiName(String apiName) {
        return objectTypeRepo.findByApiName(apiName)
                .orElseThrow(() -> new BizException("对象类型不存在: " + apiName));
    }

    /** 实例列表：物化/落库派生属性 + 行级新鲜度 */
    public Map<String, Object> list(String typeApiName) {
        ObjectTypeDef type = typeByApiName(typeApiName);
        List<PropertyDef> props = propertyRepo.findByObjectTypeIdOrderBySortOrderAscIdAsc(type.getId());
        List<Map<String, Object>> rows = new ArrayList<>();
        for (OntObject o : objectRepo.findByObjectTypeIdOrderByOntologyId(type.getId())) {
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("ontology_id", o.getOntologyId());
            row.put("synced_at", o.getSyncedAt());
            Map<String, Object> display = new LinkedHashMap<>();
            for (PropertyDef p : props) {
                if ("VIRTUAL".equals(p.getMode())) {
                    continue;
                }
                Object raw = o.getProps().get(p.getApiName());
                PropertyTransforms.TransformResult tr = PropertyTransforms.display(p, raw);
                display.put(p.getApiName(), tr.display());
            }
            row.put("props", display);
            rows.add(row);
        }
        Map<String, Object> r = new LinkedHashMap<>();
        r.put("object_type", typeBrief(type));
        r.put("columns", props.stream().filter(p -> !"VIRTUAL".equals(p.getMode()))
                .map(p -> Map.of("api_name", p.getApiName(), "display_name", p.getDisplayName(),
                        "mode", p.getMode(), "data_type", p.getDataType())).toList());
        r.put("rows", rows);
        return r;
    }

    /** 对象 360° 详情 */
    public Map<String, Object> detail(String typeApiName, String ontologyId) {
        ObjectTypeDef type = typeByApiName(typeApiName);
        OntObject obj = objectRepo.findByObjectTypeIdAndOntologyId(type.getId(), ontologyId)
                .orElseThrow(() -> new BizException("对象不存在: " + ontologyId));
        List<PropertyDef> props = propertyRepo.findByObjectTypeIdOrderBySortOrderAscIdAsc(type.getId());

        Map<String, Object> r = new LinkedHashMap<>();
        r.put("object_type", typeBrief(type));
        r.put("ontology_id", ontologyId);
        r.put("synced_at", obj.getSyncedAt());
        r.put("display", displayOf(type, obj));
        r.put("properties", props.stream().map(p -> propertyView(p, obj, false)).toList());
        r.put("aliases", aliasRepo.findByObjectTypeIdAndOntologyId(type.getId(), ontologyId).stream()
                .map(a -> Map.of("id", a.getId(), "alias_system", a.getAliasSystem(),
                        "alias_value", a.getAliasValue(), "confidence", a.getConfidence(),
                        "confirmed_by", a.getConfirmedBy())).toList());
        r.put("links", resolveLinks(type, obj));
        return r;
    }

    /** 单属性强制刷新（虚拟属性「刷新」按钮） */
    public Map<String, Object> refreshProperty(String typeApiName, String ontologyId, String propApiName) {
        ObjectTypeDef type = typeByApiName(typeApiName);
        OntObject obj = objectRepo.findByObjectTypeIdAndOntologyId(type.getId(), ontologyId)
                .orElseThrow(() -> new BizException("对象不存在: " + ontologyId));
        PropertyDef prop = propertyRepo.findByObjectTypeIdAndApiName(type.getId(), propApiName)
                .orElseThrow(() -> new BizException("属性不存在: " + propApiName));
        return propertyView(prop, obj, true);
    }

    /** 属性卡片视图：值 + 来源徽章（血缘元数据） */
    private Map<String, Object> propertyView(PropertyDef p, OntObject obj, boolean forceRefresh) {
        Map<String, Object> v = new LinkedHashMap<>();
        v.put("api_name", p.getApiName());
        v.put("display_name", p.getDisplayName());
        v.put("mode", p.getMode());
        v.put("data_type", p.getDataType());

        Map<String, Object> badge = new LinkedHashMap<>();
        badge.put("mode", p.getMode());
        if (p.getSourceSystemId() != null) {
            sourceRepo.findById(p.getSourceSystemId()).ifPresent(s -> {
                badge.put("source_code", s.getCode());
                badge.put("source_name", s.getName());
            });
        }
        if (p.getFreshnessSlaS() != null) {
            badge.put("freshness_sla_s", p.getFreshnessSlaS());
        }

        switch (p.getMode()) {
            case "MATERIALIZED" -> {
                Object raw = obj.getProps().get(p.getApiName());
                PropertyTransforms.TransformResult tr = PropertyTransforms.display(p, raw);
                v.put("value", tr.display());
                v.put("raw_value", raw);
                v.put("status", tr.unknownCode() ? "UNKNOWN_CODE" : "OK");
                badge.put("synced_at", obj.getSyncedAt());
            }
            case "VIRTUAL" -> {
                Map<String, Object> res = resolverService.resolve(p, obj.getOntologyId(), obj.getProps(), forceRefresh);
                v.put("value", res.get("value"));
                v.put("status", res.get("status"));
                badge.put("fetched_at", res.get("fetched_at"));
                badge.put("cache_hit", res.get("cache_hit"));
                if (res.get("error") != null) {
                    v.put("error", res.get("error"));
                }
            }
            case "DERIVED" -> {
                badge.put("formula", p.getDeriveFormula());
                Object stored = obj.getProps().get(p.getApiName());
                if (stored != null) {
                    v.put("value", stored);
                    v.put("status", "OK");
                    badge.put("synced_at", obj.getSyncedAt());
                } else {
                    // 依赖含虚拟属性的派生：读取时现算
                    try {
                        Map<String, Object> vars = new HashMap<>(obj.getProps());
                        for (String dep : deriveService.dependencies(p.getDeriveFormula())) {
                            if (!vars.containsKey(dep)) {
                                propertyRepo.findByObjectTypeIdAndApiName(p.getObjectTypeId(), dep)
                                        .filter(d -> "VIRTUAL".equals(d.getMode()))
                                        .ifPresent(d -> vars.put(dep, resolverService
                                                .resolve(d, obj.getOntologyId(), obj.getProps(), forceRefresh)
                                                .get("value")));
                            }
                        }
                        v.put("value", deriveService.evaluate(p.getDeriveFormula(), vars));
                        v.put("status", "OK");
                        badge.put("computed_at_read", true);
                    } catch (Exception e) {
                        v.put("value", null);
                        v.put("status", "UNAVAILABLE");
                        v.put("error", e.getMessage());
                    }
                }
            }
            default -> v.put("status", "UNKNOWN_MODE");
        }
        v.put("badge", badge);
        return v;
    }

    /** 关系区：出边按 join_rule 解析目标；入边反向扫描（demo 数据量小，直接遍历） */
    private List<Map<String, Object>> resolveLinks(ObjectTypeDef type, OntObject obj) {
        List<Map<String, Object>> links = new ArrayList<>();
        for (LinkDef l : linkRepo.findByFromObjectTypeId(type.getId())) {
            ObjectTypeDef toType = objectTypeRepo.findById(l.getToObjectTypeId()).orElse(null);
            if (toType == null) {
                continue;
            }
            String targetId = resolveJoinTarget(l, toType, obj.getProps());
            Map<String, Object> item = new LinkedHashMap<>();
            item.put("api_name", l.getApiName());
            item.put("display_name", l.getDisplayName());
            item.put("direction", "OUT");
            item.put("cardinality", l.getCardinality());
            item.put("target_type", toType.getApiName());
            item.put("targets", targetId == null ? List.of()
                    : objectRepo.findByObjectTypeIdAndOntologyId(toType.getId(), targetId)
                    .map(t -> List.of(objectBrief(toType, t))).orElse(List.of()));
            links.add(item);
        }
        for (LinkDef l : linkRepo.findByToObjectTypeId(type.getId())) {
            ObjectTypeDef fromType = objectTypeRepo.findById(l.getFromObjectTypeId()).orElse(null);
            if (fromType == null) {
                continue;
            }
            List<Map<String, Object>> targets = new ArrayList<>();
            for (OntObject candidate : objectRepo.findByObjectTypeIdOrderByOntologyId(fromType.getId())) {
                if (obj.getOntologyId().equals(resolveJoinTarget(l, type, candidate.getProps()))) {
                    targets.add(objectBrief(fromType, candidate));
                    if (targets.size() >= 50) {
                        break;
                    }
                }
            }
            Map<String, Object> item = new LinkedHashMap<>();
            item.put("api_name", l.getApiName());
            item.put("display_name", l.getDisplayName());
            item.put("direction", "IN");
            item.put("cardinality", l.getCardinality());
            item.put("target_type", fromType.getApiName());
            item.put("targets", targets);
            links.add(item);
        }
        return links;
    }

    /** join_rule 解析：via=alias 时"源编码先过别名表翻译再连"，via=direct 直接当目标本体主键 */
    private String resolveJoinTarget(LinkDef l, ObjectTypeDef toType, Map<String, Object> fromProps) {
        Map<String, Object> rule = l.getJoinRule();
        if (rule == null) {
            return null;
        }
        Object fromVal = fromProps.get(String.valueOf(rule.get("from_prop")));
        if (fromVal == null) {
            return null;
        }
        String via = String.valueOf(rule.getOrDefault("via", "direct"));
        if ("alias".equals(via)) {
            return aliasRepo.findByObjectTypeIdAndAliasSystemAndAliasValue(
                            toType.getId(), String.valueOf(rule.get("alias_system")), String.valueOf(fromVal))
                    .map(EntityAlias::getOntologyId).orElse(null);
        }
        return String.valueOf(fromVal);
    }

    /** 检索框：任意叫法 → 别名精确命中直达，其次模糊，未命中提示 */
    public Map<String, Object> search(String q) {
        Map<String, Object> r = new LinkedHashMap<>();
        r.put("query", q);
        List<Map<String, Object>> hits = new ArrayList<>();
        Set<String> seen = new LinkedHashSet<>();
        for (EntityAlias a : aliasRepo.findByAliasValue(q.trim())) {
            addHit(hits, seen, a, 1.0);
        }
        if (!hits.isEmpty()) {
            r.put("mode", hits.size() == 1 ? "DIRECT" : "CANDIDATES");
            r.put("hits", hits);
            return r;
        }
        // 模糊：包含 或 归一化相似度
        for (EntityAlias a : aliasRepo.findByAliasValueContaining(q.trim())) {
            addHit(hits, seen, a, 0.9);
        }
        if (hits.isEmpty()) {
            for (EntityAlias a : aliasRepo.findAll()) {
                double sim = NameSimilarity.similarity(q, a.getAliasValue());
                if (sim >= 0.6) {
                    addHit(hits, seen, a, sim);
                }
            }
        }
        hits.sort((x, y) -> Double.compare((double) y.get("match_score"), (double) x.get("match_score")));
        r.put("mode", hits.isEmpty() ? "MISS" : (hits.size() == 1 ? "DIRECT" : "CANDIDATES"));
        r.put("hits", hits);
        if (hits.isEmpty()) {
            r.put("hint", "没找到叫「" + q + "」的对象。如果它确实存在，可以到「身份合并 · 叫法对照表」把这个叫法登记上，下次就能搜到了。");
        }
        return r;
    }

    private void addHit(List<Map<String, Object>> hits, Set<String> seen, EntityAlias a, double score) {
        String key = a.getObjectTypeId() + ":" + a.getOntologyId();
        if (!seen.add(key)) {
            return;
        }
        ObjectTypeDef type = objectTypeRepo.findById(a.getObjectTypeId()).orElse(null);
        if (type == null) {
            return;
        }
        Map<String, Object> hit = new LinkedHashMap<>();
        hit.put("object_type", type.getApiName());
        hit.put("object_type_display", type.getDisplayName());
        hit.put("ontology_id", a.getOntologyId());
        objectRepo.findByObjectTypeIdAndOntologyId(a.getObjectTypeId(), a.getOntologyId())
                .ifPresent(o -> hit.put("display", displayOf(type, o)));
        hit.put("matched_alias", a.getAliasValue());
        hit.put("matched_alias_system", a.getAliasSystem());
        hit.put("match_score", Math.round(score * 100) / 100.0);
        hits.add(hit);
    }

    /** agent 只读视图：对象 JSON + 每个属性的血缘元数据（本体是 agent 的取数面） */
    public Map<String, Object> agentView(String typeApiName, String ontologyId) {
        Map<String, Object> detail = detail(typeApiName, ontologyId);
        Map<String, Object> r = new LinkedHashMap<>();
        r.put("object_type", detail.get("object_type"));
        r.put("ontology_id", ontologyId);
        Map<String, Object> values = new LinkedHashMap<>();
        Map<String, Object> lineage = new LinkedHashMap<>();
        for (Object pv : (List<?>) detail.get("properties")) {
            Map<?, ?> p = (Map<?, ?>) pv;
            values.put(String.valueOf(p.get("api_name")), p.get("value"));
            Map<String, Object> meta = new LinkedHashMap<>((Map<String, Object>) p.get("badge"));
            meta.put("status", p.get("status"));
            lineage.put(String.valueOf(p.get("api_name")), meta);
        }
        r.put("properties", values);
        r.put("lineage", lineage);
        r.put("aliases", detail.get("aliases"));
        r.put("links", detail.get("links"));
        return r;
    }

    private Map<String, Object> objectBrief(ObjectTypeDef type, OntObject o) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("ontology_id", o.getOntologyId());
        m.put("display", displayOf(type, o));
        m.put("props", o.getProps());
        return m;
    }

    /** 展示名：优先对象类型配置的 display_prop（场景包声明），否则首个有值属性，最后 ontology_id */
    private Object displayOf(ObjectTypeDef type, OntObject o) {
        if (type != null && type.getDisplayProp() != null) {
            Object v = o.getProps().get(type.getDisplayProp());
            if (v != null) {
                return v;
            }
        }
        return o.getProps().values().stream().filter(java.util.Objects::nonNull).findFirst()
                .orElse(o.getOntologyId());
    }

    private Map<String, Object> typeBrief(ObjectTypeDef t) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("id", t.getId());
        m.put("api_name", t.getApiName());
        m.put("display_name", t.getDisplayName());
        m.put("status", t.getStatus());
        return m;
    }
}
