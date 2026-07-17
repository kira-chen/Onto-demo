package com.onto.demo.mock;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.annotation.PostConstruct;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.core.io.ClassPathResource;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.io.InputStream;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;

/**
 * 内嵌 mock 源系统的数据底座：JSON 种子文件加载 + 查询。
 * 不建库表，模拟 CRM / ERP / OMS / WMS 四个外部系统。
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class MockDataService {

    private final ObjectMapper objectMapper;

    /** sys -> collection -> records */
    private final Map<String, Map<String, List<Map<String, Object>>>> data = new LinkedHashMap<>();

    /** sys -> collection -> 记录主键字段 */
    private static final Map<String, Map<String, String>> KEY_FIELDS = Map.of(
            "crm", Map.of("customers", "crm_id"),
            "erp", Map.of("customers", "erp_id"),
            "oms", Map.of("orders", "order_no", "order_lines", "line_id"),
            "wms", Map.of("stock", "sku")
    );

    @PostConstruct
    public void load() {
        register("crm", "customers", "mockdata/crm_customers.json");
        register("erp", "customers", "mockdata/erp_customers.json");
        register("oms", "orders", "mockdata/oms_orders.json");
        register("oms", "order_lines", "mockdata/oms_order_lines.json");
        register("wms", "stock", "mockdata/wms_stock.json");
        log.info("mock 源种子数据加载完成: {}", data.keySet());
    }

    private void register(String sys, String collection, String path) {
        try (InputStream in = new ClassPathResource(path).getInputStream()) {
            List<Map<String, Object>> records = objectMapper.readValue(in, new TypeReference<>() {
            });
            data.computeIfAbsent(sys, k -> new LinkedHashMap<>()).put(collection, records);
        } catch (IOException e) {
            throw new IllegalStateException("mock 种子数据加载失败: " + path, e);
        }
    }

    public boolean hasSystem(String sys) {
        return data.containsKey(sys);
    }

    public Set<String> collections(String sys) {
        return data.getOrDefault(sys, Map.of()).keySet();
    }

    public List<Map<String, Object>> records(String sys, String collection) {
        List<Map<String, Object>> list = data.getOrDefault(sys, Map.of()).get(collection);
        if (list == null) {
            throw new IllegalArgumentException("mock 源 " + sys + " 无集合 " + collection);
        }
        return list;
    }

    public String keyField(String sys, String collection) {
        return KEY_FIELDS.getOrDefault(sys, Map.of()).get(collection);
    }

    public Optional<Map<String, Object>> byId(String sys, String collection, String id) {
        String keyField = keyField(sys, collection);
        return records(sys, collection).stream()
                .filter(r -> String.valueOf(r.get(keyField)).equals(id))
                .findFirst();
    }

    /** 全部记录的字段并集，供建模工作台"源字段下拉" */
    public Set<String> fields(String sys, String collection) {
        Set<String> fields = new LinkedHashSet<>();
        records(sys, collection).forEach(r -> fields.addAll(r.keySet()));
        return fields;
    }

    /** 某字段在源里实际出现过的去重值，供码表映射编辑器左列 */
    public Set<String> observedValues(String sys, String collection, String field) {
        Set<String> values = new LinkedHashSet<>();
        for (Map<String, Object> r : records(sys, collection)) {
            Object v = r.get(field);
            if (v != null) {
                values.add(String.valueOf(v));
            }
        }
        return values;
    }
}
