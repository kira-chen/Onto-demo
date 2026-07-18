package com.onto.demo.scenario;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.onto.demo.common.BizException;
import com.onto.demo.mock.MockDataService;
import jakarta.annotation.PostConstruct;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.io.Resource;
import org.springframework.core.io.support.PathMatchingResourcePatternResolver;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.stream.Stream;

/**
 * 场景包仓库：系统与具体业务场景解耦的关键。
 * 场景包 = 一份自描述 JSON（源系统 + 集合数据 + 本体模型 + 同步任务），
 * 来源两种：classpath 内置（scenarios/&#42;/scenario.json，数据可外置 data_file）
 * 与运行时导入（记录内联，持久化到 ${app.scenario-dir}，重启自动恢复）。
 * 加载即把集合数据注册进 MockDataService，mock 源接口随场景动态生效。
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class ScenarioStore {

    private final ObjectMapper objectMapper;
    private final MockDataService mockDataService;

    @Value("${app.scenario-dir:data/scenarios}")
    private String scenarioDir;

    /** code -> 场景定义（集合记录已解析内联到 records） */
    private final Map<String, Map<String, Object>> scenarios = new LinkedHashMap<>();
    /** code -> BUILTIN / IMPORTED */
    private final Map<String, String> origins = new LinkedHashMap<>();

    @PostConstruct
    public void load() {
        // 1. classpath 内置场景
        try {
            Resource[] resources = new PathMatchingResourcePatternResolver()
                    .getResources("classpath*:scenarios/*/scenario.json");
            for (Resource r : resources) {
                try (InputStream in = r.getInputStream()) {
                    Map<String, Object> def = objectMapper.readValue(in, new TypeReference<>() {
                    });
                    resolveDataFiles(def, r);
                    register(def, "BUILTIN");
                } catch (Exception e) {
                    log.error("内置场景包加载失败: {}", r, e);
                }
            }
        } catch (IOException e) {
            log.error("扫描内置场景包失败", e);
        }
        // 2. 运行时导入过的场景（重启恢复）
        Path dir = Path.of(scenarioDir);
        if (Files.isDirectory(dir)) {
            try (Stream<Path> files = Files.list(dir)) {
                files.filter(p -> p.toString().endsWith(".json")).sorted().forEach(p -> {
                    try {
                        Map<String, Object> def = objectMapper.readValue(Files.readString(p), new TypeReference<>() {
                        });
                        register(def, "IMPORTED");
                    } catch (Exception e) {
                        log.error("导入场景包加载失败: {}", p, e);
                    }
                });
            } catch (IOException e) {
                log.error("扫描导入场景目录失败", e);
            }
        }
        log.info("场景包加载完成: {}", origins);
    }

    /** 内置场景的 data_file 相对 scenario.json 所在目录解析，读入后内联为 records */
    @SuppressWarnings("unchecked")
    private void resolveDataFiles(Map<String, Object> def, Resource scenarioResource) throws IOException {
        for (Object ssObj : asList(def.get("source_systems"))) {
            Map<String, Object> ss = (Map<String, Object>) ssObj;
            for (Object collObj : asList(ss.get("collections"))) {
                Map<String, Object> coll = (Map<String, Object>) collObj;
                if (coll.get("records") == null && coll.get("data_file") != null) {
                    Resource data = scenarioResource.createRelative(String.valueOf(coll.get("data_file")));
                    try (InputStream in = data.getInputStream()) {
                        coll.put("records", objectMapper.readValue(in, new TypeReference<List<Map<String, Object>>>() {
                        }));
                    }
                }
            }
        }
    }

    /** 校验必备字段并注册（含把集合数据推给 MockDataService） */
    @SuppressWarnings("unchecked")
    public void register(Map<String, Object> def, String origin) {
        String code = str(def.get("code"));
        if (code == null || str(def.get("name")) == null) {
            throw new BizException("场景包缺少 code 或 name");
        }
        List<Object> sources = asList(def.get("source_systems"));
        if (sources.isEmpty() || asList(def.get("object_types")).isEmpty()) {
            throw new BizException("场景包必须包含 source_systems 与 object_types");
        }
        for (Object ssObj : sources) {
            Map<String, Object> ss = (Map<String, Object>) ssObj;
            String sysCode = str(ss.get("code"));
            if (sysCode == null) {
                throw new BizException("场景包 source_systems 缺少 code");
            }
            for (Object collObj : asList(ss.get("collections"))) {
                Map<String, Object> coll = (Map<String, Object>) collObj;
                String name = str(coll.get("name"));
                String keyField = str(coll.get("key_field"));
                List<Map<String, Object>> records = (List<Map<String, Object>>) (List<?>) asList(coll.get("records"));
                if (name == null || keyField == null) {
                    throw new BizException("场景包集合缺少 name 或 key_field（源 " + sysCode + "）");
                }
                if (coll.get("records") == null) {
                    throw new BizException("场景包集合缺少 records（源 " + sysCode + " 集合 " + name + "）");
                }
                mockDataService.register(sysCode, name, keyField, records);
            }
        }
        scenarios.put(code, def);
        origins.put(code, origin);
    }

    /** 运行时导入：持久化到场景目录（重启恢复）并注册 */
    public void saveImported(Map<String, Object> def) {
        register(def, "IMPORTED");
        String code = str(def.get("code"));
        try {
            Path dir = Path.of(scenarioDir);
            Files.createDirectories(dir);
            Files.writeString(dir.resolve(code + ".json"),
                    objectMapper.writerWithDefaultPrettyPrinter().writeValueAsString(def));
        } catch (IOException e) {
            throw new BizException("场景包持久化失败: " + e.getMessage());
        }
    }

    public Optional<Map<String, Object>> get(String code) {
        return Optional.ofNullable(scenarios.get(code));
    }

    public List<Map<String, Object>> list() {
        List<Map<String, Object>> result = new ArrayList<>();
        scenarios.forEach((code, def) -> {
            Map<String, Object> item = new LinkedHashMap<>();
            item.put("code", code);
            item.put("name", def.get("name"));
            item.put("description", def.get("description"));
            item.put("origin", origins.get(code));
            item.put("source_systems", asList(def.get("source_systems")).size());
            item.put("object_types", asList(def.get("object_types")).size());
            result.add(item);
        });
        return result;
    }

    public static String str(Object o) {
        return o == null || String.valueOf(o).isBlank() ? null : String.valueOf(o);
    }

    @SuppressWarnings("unchecked")
    public static List<Object> asList(Object o) {
        return o instanceof List ? (List<Object>) o : List.of();
    }
}
