package com.onto.demo.service;

import com.onto.demo.common.BizException;
import com.onto.demo.entity.LinkDef;
import com.onto.demo.entity.ObjectTypeDef;
import com.onto.demo.entity.PropertyDef;
import com.onto.demo.entity.SourceSystem;
import com.onto.demo.mock.MockDataService;
import com.onto.demo.repository.LinkDefRepository;
import com.onto.demo.repository.ObjectTypeDefRepository;
import com.onto.demo.repository.PropertyDefRepository;
import com.onto.demo.repository.SourceSystemRepository;
import com.onto.demo.repository.SyncTaskRepository;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * 本体建模工作台：对象类型 / 属性 / 关系的编辑与发布完整性校验。
 */
@Service
@RequiredArgsConstructor
public class ModelingService {

    private final ObjectTypeDefRepository objectTypeRepo;
    private final PropertyDefRepository propertyRepo;
    private final LinkDefRepository linkRepo;
    private final SourceSystemRepository sourceRepo;
    private final SyncTaskRepository syncTaskRepo;
    private final MockDataService mockDataService;
    private final DeriveService deriveService;

    // ---------- 对象类型 ----------

    public List<ObjectTypeDef> listTypes() {
        return objectTypeRepo.findAll();
    }

    public ObjectTypeDef getType(Long id) {
        return objectTypeRepo.findById(id).orElseThrow(() -> new BizException("对象类型不存在: " + id));
    }

    public ObjectTypeDef getTypeByApiName(String apiName) {
        return objectTypeRepo.findByApiName(apiName)
                .orElseThrow(() -> new BizException("对象类型不存在: " + apiName));
    }

    public ObjectTypeDef createType(ObjectTypeDef t) {
        objectTypeRepo.findByApiName(t.getApiName()).ifPresent(x -> {
            throw new BizException("api_name 已存在: " + t.getApiName());
        });
        t.setStatus("DRAFT");
        return objectTypeRepo.save(t);
    }

    public ObjectTypeDef updateType(Long id, ObjectTypeDef patch) {
        ObjectTypeDef t = getType(id);
        if (patch.getDisplayName() != null) {
            t.setDisplayName(patch.getDisplayName());
        }
        if (patch.getDescription() != null) {
            t.setDescription(patch.getDescription());
        }
        if (patch.getDisplayProp() != null) {
            t.setDisplayProp(patch.getDisplayProp());
        }
        if (patch.getPkStrategy() != null) {
            t.setPkStrategy(patch.getPkStrategy());
            t.setPkSourceSystemId(patch.getPkSourceSystemId());
            t.setPkSourceField(patch.getPkSourceField());
            t.setPkPrefix(patch.getPkPrefix());
            // 主键策略属于契约级改动，改后回到草稿态需重新发布
            t.setStatus("DRAFT");
        }
        t.setUpdatedAt(OffsetDateTime.now());
        return objectTypeRepo.save(t);
    }

    @Transactional
    public void deleteType(Long id) {
        objectTypeRepo.deleteById(id);
    }

    // ---------- 属性 ----------

    public List<PropertyDef> listProps(Long objectTypeId) {
        return propertyRepo.findByObjectTypeIdOrderBySortOrderAscIdAsc(objectTypeId);
    }

    public PropertyDef createProp(Long objectTypeId, PropertyDef p) {
        getType(objectTypeId);
        propertyRepo.findByObjectTypeIdAndApiName(objectTypeId, p.getApiName()).ifPresent(x -> {
            throw new BizException("属性 api_name 已存在: " + p.getApiName());
        });
        p.setObjectTypeId(objectTypeId);
        markDraftOnStructuralChange(objectTypeId);
        return propertyRepo.save(p);
    }

    public PropertyDef updateProp(Long propId, PropertyDef patch) {
        PropertyDef p = propertyRepo.findById(propId).orElseThrow(() -> new BizException("属性不存在: " + propId));
        if (patch.getDisplayName() != null) {
            p.setDisplayName(patch.getDisplayName());
        }
        if (patch.getDataType() != null) {
            p.setDataType(patch.getDataType());
        }
        if (patch.getMode() != null) {
            p.setMode(patch.getMode());
        }
        if (patch.getSourceSystemId() != null) {
            p.setSourceSystemId(patch.getSourceSystemId());
        }
        if (patch.getSourceField() != null) {
            p.setSourceField(patch.getSourceField());
        }
        if (patch.getResolverConfig() != null) {
            p.setResolverConfig(patch.getResolverConfig());
        }
        if (patch.getDeriveFormula() != null) {
            p.setDeriveFormula(patch.getDeriveFormula());
        }
        if (patch.getTransformConfig() != null) {
            p.setTransformConfig(patch.getTransformConfig());
        }
        if (patch.getFreshnessSlaS() != null) {
            p.setFreshnessSlaS(patch.getFreshnessSlaS());
        }
        if (patch.getIsRequired() != null) {
            p.setIsRequired(patch.getIsRequired());
        }
        if (patch.getSortOrder() != null) {
            p.setSortOrder(patch.getSortOrder());
        }
        p.setUpdatedAt(OffsetDateTime.now());
        return propertyRepo.save(p);
    }

    public void deleteProp(Long propId) {
        propertyRepo.findById(propId).ifPresent(p -> {
            markDraftOnStructuralChange(p.getObjectTypeId());
            propertyRepo.deleteById(propId);
        });
    }

    private void markDraftOnStructuralChange(Long objectTypeId) {
        ObjectTypeDef t = getType(objectTypeId);
        if ("ACTIVE".equals(t.getStatus())) {
            t.setStatus("DRAFT");
            objectTypeRepo.save(t);
        }
    }

    /** 码表映射编辑器左列：该属性在源系统实际出现过的码值 */
    public Set<String> observedValues(Long propId) {
        PropertyDef p = propertyRepo.findById(propId).orElseThrow(() -> new BizException("属性不存在: " + propId));
        if (p.getSourceSystemId() == null || p.getSourceField() == null) {
            return Set.of();
        }
        SourceSystem s = sourceRepo.findById(p.getSourceSystemId())
                .orElseThrow(() -> new BizException("来源系统不存在"));
        // 优先取同步任务配置里的集合，否则扫该源全部集合找包含该字段的
        String collection = syncTaskRepo.findByObjectTypeIdAndSourceSystemId(p.getObjectTypeId(), s.getId())
                .map(t -> t.getConfig() == null ? null : (String) t.getConfig().get("collection"))
                .orElse(null);
        Set<String> values = new LinkedHashSet<>();
        for (String coll : mockDataService.collections(s.getCode())) {
            if (collection != null && !collection.equals(coll)) {
                continue;
            }
            if (mockDataService.fields(s.getCode(), coll).contains(p.getSourceField())) {
                values.addAll(mockDataService.observedValues(s.getCode(), coll, p.getSourceField()));
            }
        }
        return values;
    }

    // ---------- 关系 ----------

    public List<LinkDef> listLinks(Long objectTypeId) {
        List<LinkDef> all = new ArrayList<>(linkRepo.findByFromObjectTypeId(objectTypeId));
        all.addAll(linkRepo.findByToObjectTypeId(objectTypeId).stream()
                .filter(l -> !l.getFromObjectTypeId().equals(objectTypeId)).toList());
        return all;
    }

    public LinkDef createLink(LinkDef l) {
        getType(l.getFromObjectTypeId());
        getType(l.getToObjectTypeId());
        return linkRepo.save(l);
    }

    public void deleteLink(Long id) {
        linkRepo.deleteById(id);
    }

    // ---------- 发布（DRAFT → ACTIVE）完整性校验 ----------

    public Map<String, Object> publish(Long objectTypeId) {
        ObjectTypeDef t = getType(objectTypeId);
        List<String> problems = validate(t);
        Map<String, Object> r = new LinkedHashMap<>();
        r.put("ok", problems.isEmpty());
        r.put("problems", problems);
        if (problems.isEmpty()) {
            t.setStatus("ACTIVE");
            t.setUpdatedAt(OffsetDateTime.now());
            objectTypeRepo.save(t);
        }
        r.put("status", t.getStatus());
        return r;
    }

    public List<String> validate(ObjectTypeDef t) {
        List<String> problems = new ArrayList<>();
        // 1. 编号规则完整
        if ("BORROW".equals(t.getPkStrategy())) {
            if (t.getPkSourceSystemId() == null || t.getPkSourceField() == null || t.getPkSourceField().isBlank()) {
                problems.add("编号规则选了「沿用来源系统的编号」，但还没选定是哪个系统的哪个字段");
            }
        } else if ("MINT".equals(t.getPkStrategy())) {
            if (t.getPkPrefix() == null || t.getPkPrefix().isBlank()) {
                problems.add("编号规则选了「平台自动生成」，但还没填编号前缀（如 c_）");
            }
        } else {
            problems.add("还没选编号规则（沿用来源系统编号 / 平台自动生成）");
        }
        // 2. 属性逐条校验
        List<PropertyDef> props = listProps(t.getId());
        Set<String> propNames = new LinkedHashSet<>();
        props.forEach(p -> propNames.add(p.getApiName()));
        for (PropertyDef p : props) {
            String label = "字段「" + p.getDisplayName() + "」";
            switch (p.getMode() == null ? "" : p.getMode()) {
                case "MATERIALIZED" -> {
                    if (p.getSourceSystemId() == null || p.getSourceField() == null || p.getSourceField().isBlank()) {
                        problems.add(label + "选了定时同步，但还没配数据来自哪个系统的哪个字段");
                    }
                }
                case "VIRTUAL" -> {
                    if (p.getSourceSystemId() == null || p.getResolverConfig() == null
                            || p.getResolverConfig().get("call") == null) {
                        problems.add(label + "选了实时获取，但还没配来源系统或取数地址");
                    }
                }
                case "DERIVED" -> {
                    if (p.getDeriveFormula() == null || p.getDeriveFormula().isBlank()) {
                        problems.add(label + "选了自动计算，但还没写计算公式");
                    } else {
                        for (String dep : deriveService.dependencies(p.getDeriveFormula())) {
                            if (!propNames.contains(dep)) {
                                problems.add(label + "的计算公式用到了不存在的字段: " + dep);
                            } else if (dep.equals(p.getApiName())) {
                                problems.add(label + "的计算公式不能引用它自己");
                            }
                        }
                    }
                }
                default -> problems.add(label + "还没选取数方式（定时同步 / 实时获取 / 自动计算）");
            }
            if ("ENUM".equals(p.getDataType())) {
                Map<String, Object> cfg = p.getTransformConfig();
                if (cfg == null || !(cfg.get("code_map") instanceof Map<?, ?> m) || m.isEmpty()) {
                    problems.add(label + "是代码型字段，还没配代码翻译表");
                }
            }
        }
        // 3. 出边关系 join_rule 可解析
        for (LinkDef l : linkRepo.findByFromObjectTypeId(t.getId())) {
            String label = "关联「" + l.getDisplayName() + "」";
            Map<String, Object> rule = l.getJoinRule();
            if (rule == null || rule.get("from_prop") == null) {
                problems.add(label + "还没配用哪个字段去关联");
            } else {
                if (!propNames.contains(String.valueOf(rule.get("from_prop")))) {
                    problems.add(label + "配的关联字段不是本对象的字段: " + rule.get("from_prop"));
                }
                String via = String.valueOf(rule.getOrDefault("via", "direct"));
                if ("alias".equals(via) && rule.get("alias_system") == null) {
                    problems.add(label + "选了「经叫法对照表转换」，但还没写对方编号来自哪个系统");
                }
            }
        }
        return problems;
    }
}
