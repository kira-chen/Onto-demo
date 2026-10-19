package com.onto.demo.service;

import com.onto.demo.common.BizException;
import com.onto.demo.entity.LinkDef;
import com.onto.demo.entity.ObjectTypeDef;
import com.onto.demo.entity.OntObject;
import com.onto.demo.repository.InterfaceTypeRepository;
import com.onto.demo.repository.LinkDefRepository;
import com.onto.demo.repository.ObjectTypeDefRepository;
import com.onto.demo.repository.ObjectTypeInterfaceRepository;
import com.onto.demo.repository.OntObjectRepository;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;

import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Object Set —— 可组合的对象集合。
 *
 * <p>语义层的「通用货币」：一次检索的结果不是一张表，而是一个可继续被过滤、沿关系穿越、
 * 与其他集合做并/交/差的对象集。有了它，后续动作层的入参、AI 工具面的取数范围才有统一表达，
 * 不必每个场景各写一个专用查询接口。
 *
 * <p>集合定义（递归 JSON）：
 * <pre>
 * 基集：  {"type":"Customer","filter":[{"prop":"level","op":"eq","value":"A"}]}
 * 穿越：  {"from":&lt;集合&gt;,"link":"orders"}
 * 集合运算：{"op":"union|intersect|subtract","operands":[&lt;集合&gt;,&lt;集合&gt;]}
 * </pre>
 *
 * <p>demo 简化：求解在内存里做（数据量小），生产形态应下推成 SQL / 索引查询。
 */
@Service
@RequiredArgsConstructor
public class ObjectSetService {

    /** 单次求解允许穿越的最大深度，防御环形关系定义 */
    private static final int MAX_DEPTH = 8;

    private final ObjectTypeDefRepository objectTypeRepo;
    private final OntObjectRepository objectRepo;
    private final LinkDefRepository linkRepo;
    private final LinkResolver linkResolver;
    private final InterfaceTypeRepository interfaceRepo;
    private final ObjectTypeInterfaceRepository objectTypeInterfaceRepo;

    /** 求解结果：一个对象集 = 类型 + 有序去重的 ontology_id 集合 */
    public record ResolvedSet(ObjectTypeDef type, Set<String> ontologyIds) {
    }

    public ResolvedSet resolve(Map<String, Object> definition) {
        return resolve(definition, 0);
    }

    /**
     * 按接口检索（多态）：返回所有「实现了该接口」的对象，按具体类型分组。
     *
     * <p>这是 Interface 的核心价值——"给我所有法人主体，不管它是客户还是供应商"。本轮只做**检索**，
     * 多态集合参与并/交/差组合是丰富行为，留待未来（当前 {@link ResolvedSet} 是单类型的）。
     */
    public List<ResolvedSet> resolveByInterface(String interfaceApiName) {
        var iface = interfaceRepo.findByApiName(interfaceApiName)
                .orElseThrow(() -> new BizException("接口不存在: " + interfaceApiName));
        List<ResolvedSet> groups = new ArrayList<>();
        for (var impl : objectTypeInterfaceRepo.findByInterfaceId(iface.getId())) {
            objectTypeRepo.findById(impl.getObjectTypeId()).ifPresent(type -> {
                Set<String> ids = new LinkedHashSet<>();
                for (OntObject o : objectRepo.findByObjectTypeIdOrderByOntologyId(type.getId())) {
                    ids.add(o.getOntologyId());
                }
                groups.add(new ResolvedSet(type, ids));
            });
        }
        return groups;
    }

    private ResolvedSet resolve(Map<String, Object> def, int depth) {
        if (def == null || def.isEmpty()) {
            throw new BizException("对象集定义为空");
        }
        if (depth > MAX_DEPTH) {
            throw new BizException("对象集嵌套超过 " + MAX_DEPTH + " 层，请检查是否存在环形关系");
        }
        if (def.get("op") != null) {
            return combine(def, depth);
        }
        if (def.get("from") != null) {
            return traverse(def, depth);
        }
        return base(def);
    }

    /** 基集：按类型取全量，再按 filter 逐条过滤 */
    @SuppressWarnings("unchecked")
    private ResolvedSet base(Map<String, Object> def) {
        String typeName = String.valueOf(def.get("type"));
        ObjectTypeDef type = objectTypeRepo.findByApiName(typeName)
                .orElseThrow(() -> new BizException("对象类型不存在: " + typeName));
        List<Map<String, Object>> filters = def.get("filter") instanceof List<?> l
                ? (List<Map<String, Object>>) l : List.of();
        Set<String> ids = new LinkedHashSet<>();
        for (OntObject o : objectRepo.findByObjectTypeIdOrderByOntologyId(type.getId())) {
            if (filters.stream().allMatch(f -> matches(o.getProps(), f))) {
                ids.add(o.getOntologyId());
            }
        }
        return new ResolvedSet(type, ids);
    }

    /** 关系穿越：把源集合沿一条 link 映射成目标集合（出边按 join_rule 正解，入边反向扫描） */
    private ResolvedSet traverse(Map<String, Object> def, int depth) {
        @SuppressWarnings("unchecked")
        ResolvedSet from = resolve((Map<String, Object>) def.get("from"), depth + 1);
        String linkName = String.valueOf(def.get("link"));

        LinkDef out = linkRepo.findByFromObjectTypeId(from.type().getId()).stream()
                .filter(l -> l.getApiName().equals(linkName)).findFirst().orElse(null);
        if (out != null) {
            ObjectTypeDef toType = requireType(out.getToObjectTypeId());
            Set<String> ids = new LinkedHashSet<>();
            for (String id : from.ontologyIds()) {
                objectRepo.findByObjectTypeIdAndOntologyId(from.type().getId(), id)
                        .map(o -> linkResolver.targetOf(out, toType, o.getProps()))
                        .filter(java.util.Objects::nonNull)
                        .ifPresent(ids::add);
            }
            return new ResolvedSet(toType, ids);
        }

        LinkDef in = linkRepo.findByToObjectTypeId(from.type().getId()).stream()
                .filter(l -> l.getApiName().equals(linkName)).findFirst().orElse(null);
        if (in == null) {
            throw new BizException("对象类型 " + from.type().getApiName() + " 上没有名为 " + linkName + " 的关系");
        }
        ObjectTypeDef fromType = requireType(in.getFromObjectTypeId());
        Set<String> ids = new LinkedHashSet<>();
        for (OntObject candidate : objectRepo.findByObjectTypeIdOrderByOntologyId(fromType.getId())) {
            String target = linkResolver.targetOf(in, from.type(), candidate.getProps());
            if (target != null && from.ontologyIds().contains(target)) {
                ids.add(candidate.getOntologyId());
            }
        }
        return new ResolvedSet(fromType, ids);
    }

    /** 集合运算：并/交/差，要求各操作数同类型 */
    @SuppressWarnings("unchecked")
    private ResolvedSet combine(Map<String, Object> def, int depth) {
        String op = String.valueOf(def.get("op"));
        List<Map<String, Object>> operandDefs = def.get("operands") instanceof List<?> l
                ? (List<Map<String, Object>>) l : List.of();
        if (operandDefs.size() < 2) {
            throw new BizException("集合运算 " + op + " 至少需要两个操作数");
        }
        List<ResolvedSet> operands = new ArrayList<>();
        for (Map<String, Object> d : operandDefs) {
            operands.add(resolve(d, depth + 1));
        }
        ObjectTypeDef type = operands.get(0).type();
        for (ResolvedSet s : operands) {
            if (!s.type().getId().equals(type.getId())) {
                throw new BizException("集合运算要求同类型操作数，收到 "
                        + type.getApiName() + " 与 " + s.type().getApiName());
            }
        }
        Set<String> acc = new LinkedHashSet<>(operands.get(0).ontologyIds());
        for (ResolvedSet s : operands.subList(1, operands.size())) {
            switch (op) {
                case "union" -> acc.addAll(s.ontologyIds());
                case "intersect" -> acc.retainAll(s.ontologyIds());
                case "subtract" -> acc.removeAll(s.ontologyIds());
                default -> throw new BizException("未知集合运算: " + op + "，可选 union / intersect / subtract");
            }
        }
        return new ResolvedSet(type, acc);
    }

    private ObjectTypeDef requireType(Long id) {
        return objectTypeRepo.findById(id)
                .orElseThrow(() -> new BizException("关系指向的对象类型不存在: " + id));
    }

    /**
     * 单条过滤判定。数值型走 BigDecimal 比较，其余按字符串——demo 口径，够表达常见筛选。
     */
    private boolean matches(Map<String, Object> props, Map<String, Object> filter) {
        String prop = String.valueOf(filter.get("prop"));
        String op = String.valueOf(filter.getOrDefault("op", "eq"));
        Object actual = props.get(prop);
        Object expected = filter.get("value");

        return switch (op) {
            case "is_null" -> actual == null;
            case "not_null" -> actual != null;
            case "eq" -> actual != null && String.valueOf(actual).equals(String.valueOf(expected));
            case "ne" -> actual == null || !String.valueOf(actual).equals(String.valueOf(expected));
            case "contains" -> actual != null && String.valueOf(actual).contains(String.valueOf(expected));
            case "in" -> actual != null && expected instanceof List<?> vs
                    && vs.stream().anyMatch(v -> String.valueOf(v).equals(String.valueOf(actual)));
            case "gt", "gte", "lt", "lte" -> {
                Integer c = compare(actual, expected);
                // 不可比一律不命中：否则 null 值会被 lt/lte 误收进集合
                yield c != null && switch (op) {
                    case "gt" -> c > 0;
                    case "gte" -> c >= 0;
                    case "lt" -> c < 0;
                    default -> c <= 0;
                };
            }
            default -> throw new BizException("未知过滤操作: " + op);
        };
    }

    /** @return 比较结果；null 表示不可比（有一侧为空或非数字） */
    private Integer compare(Object actual, Object expected) {
        if (actual == null || expected == null) {
            return null;
        }
        try {
            return new BigDecimal(String.valueOf(actual)).compareTo(new BigDecimal(String.valueOf(expected)));
        } catch (NumberFormatException e) {
            return null;
        }
    }
}
