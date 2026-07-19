package com.onto.demo.service;

import com.onto.demo.common.BizException;
import com.onto.demo.entity.DqAlert;
import com.onto.demo.entity.PropertyDef;
import com.onto.demo.repository.DqAlertRepository;
import com.onto.demo.repository.ObjectTypeDefRepository;
import com.onto.demo.repository.PropertyDefRepository;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;

import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 数据质量告警：未知码值在边界上变工单；补完码表后「重放」关闭告警。
 */
@Service
@RequiredArgsConstructor
public class DqService {

    private final DqAlertRepository dqRepo;
    private final PropertyDefRepository propertyRepo;
    private final ObjectTypeDefRepository objectTypeRepo;

    public List<Map<String, Object>> list(String status) {
        List<DqAlert> alerts = status == null || status.isBlank()
                ? dqRepo.findAllByOrderByCreatedAtDesc()
                : dqRepo.findByStatusOrderByCreatedAtDesc(status);
        List<Map<String, Object>> result = new ArrayList<>();
        for (DqAlert a : alerts) {
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("id", a.getId());
            row.put("property_def_id", a.getPropertyDefId());
            propertyRepo.findById(a.getPropertyDefId()).ifPresent(p -> {
                row.put("property", Map.of("api_name", p.getApiName(), "display_name", p.getDisplayName()));
                row.put("object_type_id", p.getObjectTypeId());
                objectTypeRepo.findById(p.getObjectTypeId()).ifPresent(t ->
                        row.put("object_type", Map.of("api_name", t.getApiName(),
                                "display_name", t.getDisplayName())));
            });
            row.put("ontology_id", a.getOntologyId());
            row.put("raw_value", a.getRawValue());
            row.put("rule", a.getRule());
            row.put("status", a.getStatus());
            row.put("created_at", a.getCreatedAt());
            row.put("resolved_at", a.getResolvedAt());
            result.add(row);
        }
        return result;
    }

    /**
     * 重放：用当前码表重新校验告警涉及的原始值。补完码表后码值可识别 → 告警关闭。
     * 同属性同原始值的其他 OPEN 告警一并处理。
     */
    public Map<String, Object> replay(Long alertId) {
        DqAlert alert = dqRepo.findById(alertId).orElseThrow(() -> new BizException("告警不存在: " + alertId));
        PropertyDef prop = propertyRepo.findById(alert.getPropertyDefId())
                .orElseThrow(() -> new BizException("告警关联属性已删除"));
        Map<String, Object> r = new LinkedHashMap<>();
        if ("TYPE_ERROR".equals(alert.getRule()) || "REQUIRED_MISSING".equals(alert.getRule())) {
            r.put("resolved", false);
            r.put("message", "这类问题不用手动核销：修好源数据、或在字段上配好归一规则（剥单位/换算/日期格式）后，"
                    + "重新同步一次，值合格了会自动核销。");
            return r;
        }
        if (!"UNKNOWN_ENUM".equals(alert.getRule())) {
            throw new BizException("未知的问题类型: " + alert.getRule());
        }
        PropertyTransforms.TransformResult tr = PropertyTransforms.display(prop, alert.getRawValue());
        if (tr.unknownCode()) {
            r.put("resolved", false);
            r.put("message", "代码 " + alert.getRawValue() + " 还没翻译。先到「业务对象」页把它加进这个字段的代码翻译表，再回来核销。");
            return r;
        }
        int closed = 0;
        for (DqAlert same : dqRepo.findByPropertyDefIdAndStatus(prop.getId(), "OPEN")) {
            if (String.valueOf(alert.getRawValue()).equals(String.valueOf(same.getRawValue()))) {
                same.setStatus("RESOLVED");
                same.setResolvedAt(OffsetDateTime.now());
                dqRepo.save(same);
                closed++;
            }
        }
        r.put("resolved", true);
        r.put("mapped_value", tr.display());
        r.put("closed_alerts", closed);
        return r;
    }
}
