package com.onto.demo.mock;

import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;

import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

/**
 * 内嵌 mock 源系统的数据底座：**动态注册表**，不绑定任何具体场景。
 * 数据由 ScenarioStore 在场景包加载/导入时注册进来。
 */
@Slf4j
@Service
public class MockDataService {

    private record Collection(String keyField, List<Map<String, Object>> records) {
    }

    /** sys -> collection -> 数据（场景包注册，动态可增） */
    private final Map<String, Map<String, Collection>> data = new ConcurrentHashMap<>();

    /** 场景包加载时注册一个集合；同源同名集合后注册者覆盖 */
    public void register(String sys, String collection, String keyField, List<Map<String, Object>> records) {
        data.computeIfAbsent(sys, k -> new ConcurrentHashMap<>())
                .put(collection, new Collection(keyField, List.copyOf(records)));
        log.info("mock 源注册集合: {}/{} key={} records={}", sys, collection, keyField, records.size());
    }

    public boolean hasSystem(String sys) {
        return data.containsKey(sys);
    }

    public Set<String> collections(String sys) {
        return data.getOrDefault(sys, Map.of()).keySet();
    }

    public List<Map<String, Object>> records(String sys, String collection) {
        Collection c = data.getOrDefault(sys, Map.of()).get(collection);
        if (c == null) {
            throw new IllegalArgumentException("mock 源 " + sys + " 无集合 " + collection);
        }
        return c.records();
    }

    public String keyField(String sys, String collection) {
        Collection c = data.getOrDefault(sys, Map.of()).get(collection);
        return c == null ? null : c.keyField();
    }

    public Optional<Map<String, Object>> byId(String sys, String collection, String id) {
        String keyField = keyField(sys, collection);
        if (keyField == null) {
            return Optional.empty();
        }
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
