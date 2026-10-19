package com.onto.demo.service;

import com.onto.demo.entity.EntityAlias;
import com.onto.demo.entity.LinkDef;
import com.onto.demo.entity.ObjectTypeDef;
import com.onto.demo.repository.EntityAliasRepository;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;

import java.util.Map;

/**
 * 关系解析：按 link_def.join_rule 从源对象属性算出目标对象的 ontology_id。
 *
 * <p>对象 360° 的关系区与 Object Set 的关系穿越共用这一处判定，避免两套走法对同一条 join_rule
 * 给出不同结果。
 */
@Service
@RequiredArgsConstructor
public class LinkResolver {

    private final EntityAliasRepository aliasRepo;

    /**
     * join_rule 解析：via=alias 时「源编码先过别名表翻译再连」，via=direct 直接当目标本体主键。
     *
     * @return 目标对象 ontology_id；源属性无值或别名翻译不到则 null
     */
    public String targetOf(LinkDef link, ObjectTypeDef toType, Map<String, Object> fromProps) {
        Map<String, Object> rule = link.getJoinRule();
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
}
