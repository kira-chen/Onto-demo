package com.onto.demo.service;

import com.onto.demo.entity.PropertyDef;

import java.util.Map;

/**
 * 读取层的值转换：ENUM 码表映射。props 落库存源系统原始值，展示时才翻译，
 * 这样"补码表"后无需回刷数据即可生效（重放仅用于关闭告警）。
 */
public final class PropertyTransforms {

    private PropertyTransforms() {
    }

    public record TransformResult(Object display, boolean unknownCode) {
    }

    @SuppressWarnings("unchecked")
    public static TransformResult display(PropertyDef prop, Object raw) {
        if (raw == null || !"ENUM".equals(prop.getDataType())) {
            return new TransformResult(raw, false);
        }
        Map<String, Object> cfg = prop.getTransformConfig();
        if (cfg == null || !(cfg.get("code_map") instanceof Map)) {
            return new TransformResult(raw, false);
        }
        Map<String, Object> codeMap = (Map<String, Object>) cfg.get("code_map");
        Object mapped = codeMap.get(String.valueOf(raw));
        if (mapped != null) {
            return new TransformResult(mapped, false);
        }
        return new TransformResult(raw, true);
    }

    /** 未知码值策略：ALERT（默认）/ PASS */
    public static boolean alertOnUnknown(PropertyDef prop) {
        Map<String, Object> cfg = prop.getTransformConfig();
        if (cfg == null) {
            return true;
        }
        return !"PASS".equals(String.valueOf(cfg.getOrDefault("unknown_policy", "ALERT")));
    }
}
