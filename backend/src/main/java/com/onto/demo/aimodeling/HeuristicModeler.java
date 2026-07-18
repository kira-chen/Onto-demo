package com.onto.demo.aimodeling;

import org.springframework.stereotype.Component;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

import static com.onto.demo.scenario.ScenarioStore.asList;
import static com.onto.demo.scenario.ScenarioStore.str;

/**
 * 规则引擎建模器：AI 的 fallback 路径（也支撑未配置 API Key 的演示）。
 * 只做机械推断（字段类型/主键/展示字段），不做业务判断——产出可用但保守的初稿，
 * 假设清单明确标注局限，供人工在工作区补齐。
 */
@Component
public class HeuristicModeler {

    @SuppressWarnings("unchecked")
    public Map<String, Object> generate(Map<String, Object> materials, String scenarioCode) {
        List<Map<String, Object>> objectTypes = new ArrayList<>();
        List<Map<String, Object>> sourceSystems = new ArrayList<>();
        List<Map<String, Object>> syncTasks = new ArrayList<>();
        List<String> assumptions = new ArrayList<>();
        assumptions.add("本草稿由规则引擎生成（未接入 AI），只做了字段类型等机械推断，没有做业务判断。");
        assumptions.add("对象划分 = 每张数据表一个对象，未识别主子表关系与跨表关联，需人工补建关联。");
        assumptions.add("未设计跨系统身份合并规则（强证据/相似度匹配），多系统数据不会自动合并，需人工配置。");

        for (Object sysObj : asList(materials.get("systems"))) {
            Map<String, Object> sys = (Map<String, Object>) sysObj;
            String sysCode = str(sys.get("code"));
            Map<String, Object> ss = new LinkedHashMap<>();
            ss.put("code", sysCode);
            ss.put("name", sys.get("name") == null ? sysCode : sys.get("name"));
            List<Map<String, Object>> colls = new ArrayList<>();

            for (Object collObj : asList(sys.get("collections"))) {
                Map<String, Object> coll = (Map<String, Object>) collObj;
                String collName = str(coll.get("name"));
                String keyField = str(coll.get("key_field"));
                List<Map<String, Object>> records = (List<Map<String, Object>>) (List<?>) asList(coll.get("records"));
                colls.add(Map.of("name", collName, "key_field", keyField));

                String apiName = toPascal(singular(collName));
                Map<String, Object> ot = new LinkedHashMap<>();
                ot.put("api_name", apiName);
                ot.put("display_name", apiName);
                ot.put("pk_strategy", "BORROW");
                ot.put("pk_source_system", sysCode);
                ot.put("pk_source_field", keyField);
                ot.put("description", "规则引擎按数据表 " + sysCode + "/" + collName + " 生成");

                List<Map<String, Object>> props = new ArrayList<>();
                Set<String> fields = new LinkedHashSet<>();
                records.forEach(r -> fields.addAll(r.keySet()));
                String displayProp = null;
                int order = 0;
                for (String field : fields) {
                    Map<String, Object> p = new LinkedHashMap<>();
                    p.put("api_name", field);
                    p.put("display_name", field);
                    p.put("data_type", inferType(field, records));
                    p.put("mode", "MATERIALIZED");
                    p.put("source_system", sysCode);
                    p.put("source_field", field);
                    p.put("is_required", field.equals(keyField));
                    p.put("sort_order", ++order);
                    props.add(p);
                    if (displayProp == null && field.toLowerCase().contains("name")) {
                        displayProp = field;
                    }
                }
                ot.put("display_prop", displayProp != null ? displayProp : keyField);
                ot.put("properties", props);
                ot.put("links", List.of());
                objectTypes.add(ot);

                syncTasks.add(Map.of(
                        "object_type", apiName,
                        "source_system", sysCode,
                        "config", Map.of("collection", collName, "record_key_field", keyField)));
            }
            ss.put("collections", colls);
            sourceSystems.add(ss);
        }

        Map<String, Object> scenario = new LinkedHashMap<>();
        scenario.put("code", scenarioCode);
        scenario.put("name", str(materials.get("business_desc")) != null
                ? firstLine(str(materials.get("business_desc"))) : scenarioCode);
        scenario.put("description", "规则引擎生成的初稿");
        scenario.put("auto_publish", true);
        scenario.put("source_systems", sourceSystems);
        scenario.put("object_types", objectTypes);
        scenario.put("sync_tasks", syncTasks);

        Map<String, Object> result = new LinkedHashMap<>();
        result.put("scenario", scenario);
        result.put("assumptions", assumptions);
        return result;
    }

    private String inferType(String field, List<Map<String, Object>> records) {
        boolean allBool = true;
        boolean allNumber = true;
        boolean allInt = true;
        boolean anyValue = false;
        boolean dateLike = true;
        for (Map<String, Object> r : records) {
            Object v = r.get(field);
            if (v == null) {
                continue;
            }
            anyValue = true;
            if (!(v instanceof Boolean)) {
                allBool = false;
            }
            if (v instanceof Number n) {
                if (n.doubleValue() != Math.floor(n.doubleValue())) {
                    allInt = false;
                }
            } else {
                allNumber = false;
                allInt = false;
            }
            if (!(v instanceof String s) || !s.matches("\\d{4}-\\d{2}-\\d{2}([T ].*)?")) {
                dateLike = false;
            }
        }
        if (!anyValue) {
            return "STRING";
        }
        if (allBool) {
            return "BOOL";
        }
        if (allNumber) {
            return allInt ? "INT" : "DECIMAL";
        }
        if (dateLike) {
            return "DATE";
        }
        return "STRING";
    }

    private String toPascal(String s) {
        StringBuilder sb = new StringBuilder();
        for (String part : s.split("[_\\-\\s]+")) {
            if (!part.isEmpty()) {
                sb.append(Character.toUpperCase(part.charAt(0))).append(part.substring(1));
            }
        }
        return sb.isEmpty() ? "Object" : sb.toString();
    }

    private String singular(String s) {
        if (s.endsWith("ies")) {
            return s.substring(0, s.length() - 3) + "y";
        }
        if (s.endsWith("s") && !s.endsWith("ss")) {
            return s.substring(0, s.length() - 1);
        }
        return s;
    }

    private String firstLine(String s) {
        String line = s.strip().split("\n")[0];
        return line.length() > 40 ? line.substring(0, 40) : line;
    }
}
