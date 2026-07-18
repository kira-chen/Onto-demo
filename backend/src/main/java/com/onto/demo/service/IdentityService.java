package com.onto.demo.service;

import com.onto.demo.common.BizException;
import com.onto.demo.entity.AliasCandidate;
import com.onto.demo.entity.EntityAlias;
import com.onto.demo.entity.ObjectTypeDef;
import com.onto.demo.entity.OntObject;
import com.onto.demo.repository.AliasCandidateRepository;
import com.onto.demo.repository.EntityAliasRepository;
import com.onto.demo.repository.ObjectTypeDefRepository;
import com.onto.demo.repository.OntObjectRepository;
import com.onto.demo.repository.PropertyDefRepository;
import com.onto.demo.repository.SourceSystemRepository;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;

/**
 * 身份对齐工作台：待确认队列裁决 + 别名台账维护 + 统计。
 */
@Service
@RequiredArgsConstructor
public class IdentityService {

    private final AliasCandidateRepository candidateRepo;
    private final EntityAliasRepository aliasRepo;
    private final OntObjectRepository objectRepo;
    private final ObjectTypeDefRepository objectTypeRepo;
    private final PropertyDefRepository propertyRepo;
    private final SourceSystemRepository sourceRepo;
    private final SyncService syncService;

    /** 待确认队列（带候选对象 360° 摘要，供并排比对） */
    public List<Map<String, Object>> pendingCandidates() {
        List<Map<String, Object>> result = new ArrayList<>();
        for (AliasCandidate c : candidateRepo.findByStatusOrderByScoreDesc("PENDING")) {
            Map<String, Object> item = new LinkedHashMap<>();
            item.put("id", c.getId());
            item.put("object_type_id", c.getObjectTypeId());
            objectTypeRepo.findById(c.getObjectTypeId())
                    .ifPresent(t -> item.put("object_type", Map.of(
                            "api_name", t.getApiName(), "display_name", t.getDisplayName())));
            item.put("alias_system", c.getAliasSystem());
            item.put("alias_value", c.getAliasValue());
            item.put("raw_record", c.getRawRecord());
            item.put("candidate_ontology_id", c.getCandidateOntologyId());
            item.put("score", c.getScore());
            item.put("evidence", c.getEvidence());
            item.put("created_at", c.getCreatedAt());
            if (c.getCandidateOntologyId() != null) {
                objectRepo.findByObjectTypeIdAndOntologyId(c.getObjectTypeId(), c.getCandidateOntologyId())
                        .ifPresent(o -> {
                            item.put("candidate_props", o.getProps());
                            item.put("candidate_aliases", aliasRepo
                                    .findByObjectTypeIdAndOntologyId(c.getObjectTypeId(), o.getOntologyId())
                                    .stream().map(this::aliasBrief).toList());
                        });
            }
            result.add(item);
        }
        return result;
    }

    /**
     * 裁决候选。accept=true 时写入 entity_alias（confidence=score，confirmed_by=当前用户），
     * 并立即把候选携带的原始记录合并进对象，不必等下轮同步。
     *
     * @param targetOntologyId 可选：无候选/候选不对时人工指定归属
     */
    @Transactional
    public Map<String, Object> decide(Long candidateId, boolean accept, String targetOntologyId, String decidedBy) {
        AliasCandidate c = candidateRepo.findById(candidateId)
                .orElseThrow(() -> new BizException("候选不存在: " + candidateId));
        if (!"PENDING".equals(c.getStatus())) {
            throw new BizException("候选已裁决过: " + c.getStatus());
        }
        c.setDecidedBy(decidedBy);
        c.setDecidedAt(OffsetDateTime.now());
        Map<String, Object> r = new LinkedHashMap<>();
        if (!accept) {
            c.setStatus("REJECTED");
            candidateRepo.save(c);
            r.put("status", "REJECTED");
            return r;
        }
        String ontologyId = targetOntologyId != null && !targetOntologyId.isBlank()
                ? targetOntologyId : c.getCandidateOntologyId();
        if (ontologyId == null) {
            throw new BizException("该候选无算法归属，请指定 target_ontology_id");
        }
        ObjectTypeDef type = objectTypeRepo.findById(c.getObjectTypeId())
                .orElseThrow(() -> new BizException("对象类型不存在"));
        objectRepo.findByObjectTypeIdAndOntologyId(type.getId(), ontologyId)
                .orElseThrow(() -> new BizException("归属对象不存在: " + ontologyId));

        EntityAlias alias = new EntityAlias();
        alias.setObjectTypeId(type.getId());
        alias.setOntologyId(ontologyId);
        alias.setAliasSystem(c.getAliasSystem());
        alias.setAliasValue(c.getAliasValue());
        alias.setConfidence(c.getScore() == null ? new BigDecimal("0.90") : c.getScore());
        alias.setConfirmedBy("FDE:" + decidedBy);
        aliasRepo.save(alias);

        // 裁决通过即补数：候选携带的原始记录直接合并进对象
        if (c.getRawRecord() != null) {
            sourceRepo.findByCode(c.getAliasSystem()).ifPresent(source ->
                    syncService.applyRecordToObject(type, source,
                            propertyRepo.findByObjectTypeIdOrderBySortOrderAscIdAsc(type.getId()),
                            ontologyId, c.getRawRecord()));
        }
        c.setStatus("ACCEPTED");
        candidateRepo.save(c);
        r.put("status", "ACCEPTED");
        r.put("ontology_id", ontologyId);
        return r;
    }

    /** 别名台账：按对象聚合，一行一个对象、别名为 chips */
    public List<Map<String, Object>> ledger(Long objectTypeId) {
        ObjectTypeDef type = objectTypeRepo.findById(objectTypeId).orElse(null);
        Map<String, List<EntityAlias>> byOntology = new TreeMap<>();
        for (EntityAlias a : aliasRepo.findByObjectTypeId(objectTypeId)) {
            byOntology.computeIfAbsent(a.getOntologyId(), k -> new ArrayList<>()).add(a);
        }
        List<Map<String, Object>> result = new ArrayList<>();
        byOntology.forEach((ontologyId, aliases) -> {
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("ontology_id", ontologyId);
            objectRepo.findByObjectTypeIdAndOntologyId(objectTypeId, ontologyId)
                    .ifPresent(o -> row.put("display", displayOf(type, o)));
            row.put("aliases", aliases.stream().map(this::aliasBrief).toList());
            result.add(row);
        });
        return result;
    }

    public EntityAlias addAlias(Long objectTypeId, String ontologyId, String aliasSystem, String aliasValue,
                                String user) {
        objectRepo.findByObjectTypeIdAndOntologyId(objectTypeId, ontologyId)
                .orElseThrow(() -> new BizException("对象不存在: " + ontologyId));
        aliasRepo.findByObjectTypeIdAndAliasSystemAndAliasValue(objectTypeId, aliasSystem, aliasValue)
                .ifPresent(a -> {
                    throw new BizException("这个叫法已经登记给 " + a.getOntologyId() + " 了（同一个叫法只能指向一个对象）");
                });
        EntityAlias alias = new EntityAlias();
        alias.setObjectTypeId(objectTypeId);
        alias.setOntologyId(ontologyId);
        alias.setAliasSystem(aliasSystem);
        alias.setAliasValue(aliasValue);
        alias.setConfidence(BigDecimal.ONE);
        alias.setConfirmedBy("USER:" + user);
        return aliasRepo.save(alias);
    }

    public void removeAlias(Long aliasId) {
        aliasRepo.deleteById(aliasId);
    }

    /** 顶部统计条：已归户 / 待确认 / 多源覆盖率 */
    public List<Map<String, Object>> stats() {
        List<Map<String, Object>> result = new ArrayList<>();
        for (ObjectTypeDef t : objectTypeRepo.findAll()) {
            long objects = objectRepo.countByObjectTypeId(t.getId());
            List<EntityAlias> aliases = aliasRepo.findByObjectTypeId(t.getId());
            long multiSource = aliases.stream()
                    .collect(java.util.stream.Collectors.groupingBy(EntityAlias::getOntologyId,
                            java.util.stream.Collectors.mapping(EntityAlias::getAliasSystem,
                                    java.util.stream.Collectors.toSet())))
                    .values().stream().filter(s -> s.size() >= 2).count();
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("object_type", t.getApiName());
            row.put("display_name", t.getDisplayName());
            row.put("objects", objects);
            row.put("aliases", aliases.size());
            row.put("pending", candidateRepo.countByObjectTypeIdAndStatus(t.getId(), "PENDING"));
            row.put("multi_source_rate", objects == 0 ? 0 : Math.round(multiSource * 100.0 / objects) / 100.0);
            result.add(row);
        }
        return result;
    }

    private Map<String, Object> aliasBrief(EntityAlias a) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("id", a.getId());
        m.put("alias_system", a.getAliasSystem());
        m.put("alias_value", a.getAliasValue());
        m.put("confidence", a.getConfidence());
        m.put("confirmed_by", a.getConfirmedBy());
        return m;
    }

    /** 展示名：优先对象类型配置的 display_prop（场景包声明），不再硬编码字段偏好 */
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
}
