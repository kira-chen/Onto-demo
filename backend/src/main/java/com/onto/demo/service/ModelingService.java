package com.onto.demo.service;

import com.onto.demo.common.BizException;
import com.onto.demo.entity.LinkDef;
import com.onto.demo.entity.ObjectTypeDef;
import com.onto.demo.entity.PropertyDef;
import com.onto.demo.entity.SourceSystem;
import com.onto.demo.mock.MockDataService;
import com.onto.demo.entity.InterfaceProperty;
import com.onto.demo.entity.SharedPropertyType;
import com.onto.demo.repository.InterfacePropertyRepository;
import com.onto.demo.repository.InterfaceTypeRepository;
import com.onto.demo.repository.LinkDefRepository;
import com.onto.demo.repository.ObjectTypeDefRepository;
import com.onto.demo.repository.ObjectTypeInterfaceRepository;
import com.onto.demo.repository.PropertyDefRepository;
import com.onto.demo.repository.SharedPropertyTypeRepository;
import com.onto.demo.repository.SourceSystemRepository;
import com.onto.demo.repository.SyncTaskRepository;
import com.onto.demo.repository.ValueTypeRepository;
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
    private final ValueTypeRepository valueTypeRepo;
    private final SharedPropertyTypeRepository sharedPropertyRepo;
    private final InterfaceTypeRepository interfaceRepo;
    private final InterfacePropertyRepository interfacePropertyRepo;
    private final ObjectTypeInterfaceRepository objectTypeInterfaceRepo;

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
        if (patch.getIdentityConfig() != null) {
            // 归户策略变了，等于「谁和谁是同一个实体」的判定变了，属契约级改动，需重新发布
            t.setIdentityConfig(patch.getIdentityConfig());
            t.setStatus("DRAFT");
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
        if (patch.getSensitivity() != null) {
            p.setSensitivity(patch.getSensitivity());
        }
        if (patch.getSharedPropertyTypeId() != null) {
            p.setSharedPropertyTypeId(patch.getSharedPropertyTypeId());
        }
        if (patch.getValueTypeId() != null) {
            p.setValueTypeId(patch.getValueTypeId());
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

    /** 属性敏感级合法取值，与 {@link AccessPolicy} 的许可级同一套梯度 */
    private static final List<String> ACCESS_LEVELS = List.of("PUBLIC", "INTERNAL", "CONFIDENTIAL");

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
            if (!ACCESS_LEVELS.contains(p.getSensitivity() == null ? "PUBLIC" : p.getSensitivity())) {
                problems.add(label + "的敏感级取值非法: " + p.getSensitivity() + "，可选 " + ACCESS_LEVELS);
            }
            // 属性基于共享属性类型时，基础类型须与共享定义一致（口径一致性）
            if (p.getSharedPropertyTypeId() != null) {
                sharedPropertyRepo.findById(p.getSharedPropertyTypeId()).ifPresent(spt -> {
                    if (p.getDataType() != null && !p.getDataType().equals(spt.getDataType())) {
                        problems.add(label + "基于共享属性「" + spt.getDisplayName() + "」，但类型不一致（本地 "
                                + p.getDataType() + " ≠ 共享 " + spt.getDataType() + "）");
                    }
                });
            }
        }
        // 2.5 归户策略（语义层事实：靠什么把多个源的记录认成同一个实体）
        problems.addAll(validateIdentity(t, props, propNames));
        // 2.6 接口一致性：实现某接口，就必须提供覆盖其必填共享属性的属性
        problems.addAll(validateInterfaces(t, props));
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

    /**
     * 归户策略校验。
     *
     * <p>缺失只在「确实要跨源归户」时才算问题：对象只从权威源单源接入时，记录靠主键直接落户，
     * 用不上归户策略；一旦有第二个源的属性接进来，没有策略意味着那个源的记录会全量堆进待确认队列。
     *
     * <p>只看物化属性：虚拟属性是读时按单个对象穿透取值，派生属性是本地计算，二者都不会带来
     * 需要认领的外部记录，不构成归户需求。
     */
    /**
     * 接口一致性校验：对象类型实现某接口，就必须为该接口的**必填共享属性**各提供一个属性
     * （通过 property.shared_property_type_id 指向）。这是 Interface 作为「本体级多态契约」的落点。
     */
    private List<String> validateInterfaces(ObjectTypeDef t, List<PropertyDef> props) {
        List<String> problems = new ArrayList<>();
        Set<Long> covered = new LinkedHashSet<>();
        for (PropertyDef p : props) {
            if (p.getSharedPropertyTypeId() != null) {
                covered.add(p.getSharedPropertyTypeId());
            }
        }
        for (var impl : objectTypeInterfaceRepo.findByObjectTypeId(t.getId())) {
            var iface = interfaceRepo.findById(impl.getInterfaceId()).orElse(null);
            if (iface == null) {
                continue;
            }
            for (InterfaceProperty ip : interfacePropertyRepo.findByInterfaceId(iface.getId())) {
                if (Boolean.TRUE.equals(ip.getRequired()) && !covered.contains(ip.getSharedPropertyTypeId())) {
                    SharedPropertyType spt = sharedPropertyRepo.findById(ip.getSharedPropertyTypeId()).orElse(null);
                    String sptName = spt == null ? ("#" + ip.getSharedPropertyTypeId()) : spt.getDisplayName();
                    problems.add("实现了接口「" + iface.getDisplayName() + "」，但缺少覆盖其必填共享属性「"
                            + sptName + "」的字段（需某个属性基于该共享属性类型）");
                }
            }
        }
        return problems;
    }

    private List<String> validateIdentity(ObjectTypeDef t, List<PropertyDef> props, Set<String> propNames) {
        List<String> problems = new ArrayList<>();
        Map<String, Object> identity = t.getIdentityConfig();

        Set<Long> nonAuthoritySources = new LinkedHashSet<>();
        for (PropertyDef p : props) {
            if ("MATERIALIZED".equals(p.getMode()) && p.getSourceSystemId() != null
                    && !p.getSourceSystemId().equals(t.getPkSourceSystemId())) {
                nonAuthoritySources.add(p.getSourceSystemId());
            }
        }

        if (identity == null || identity.isEmpty()) {
            if (!nonAuthoritySources.isEmpty()) {
                problems.add("这个对象要从 " + (nonAuthoritySources.size() + 1)
                        + " 个系统取数，但还没配归户规则（靠哪个字段认出「是同一个客户」）"
                        + "——不配的话，非权威源的记录会全部进待确认队列等人工裁决");
            }
            return problems;
        }

        if (identity.get("strong") instanceof List<?> strong) {
            for (Object ruleObj : strong) {
                if (!(ruleObj instanceof Map<?, ?> rule)) {
                    problems.add("归户规则的强证据项格式不对，应为 {prop, field}");
                    continue;
                }
                Object prop = rule.get("prop");
                if (prop == null || !propNames.contains(String.valueOf(prop))) {
                    problems.add("归户强证据引用了不存在的字段: " + prop);
                }
                if (rule.get("field") == null) {
                    problems.add("归户强证据「" + prop + "」还没写对应源系统里的字段名");
                }
            }
        }

        if (identity.get("fuzzy") instanceof Map<?, ?> fuzzy) {
            Object prop = fuzzy.get("prop");
            if (prop == null || !propNames.contains(String.valueOf(prop))) {
                problems.add("归户模糊匹配引用了不存在的字段: " + prop);
            }
            if (fuzzy.get("field") == null) {
                problems.add("归户模糊匹配还没写对应源系统里的字段名");
            }
            Object threshold = fuzzy.get("threshold");
            if (threshold != null) {
                try {
                    double v = Double.parseDouble(String.valueOf(threshold));
                    if (v <= 0 || v > 1) {
                        problems.add("归户模糊匹配的相似度阈值应在 0~1 之间，当前: " + threshold);
                    }
                } catch (NumberFormatException e) {
                    problems.add("归户模糊匹配的相似度阈值不是数字: " + threshold);
                }
            }
        }
        return problems;
    }
}
