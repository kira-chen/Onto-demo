package com.onto.demo.mock;

import com.onto.demo.repository.SourceSystemRepository;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.Map;

/**
 * 内嵌 mock 源系统接口（模拟外部系统，不走 ResultVO 包装）。
 * 源系统在后台被停用（status=DISABLED）时整体返回 503，用于演示虚拟属性降级。
 */
@RestController
@RequestMapping("/mock/{sys}")
@RequiredArgsConstructor
public class MockSourceController {

    private final MockDataService mockDataService;
    private final SourceSystemRepository sourceSystemRepository;

    private ResponseEntity<Object> unavailableIfDisabled(String sys) {
        if (!mockDataService.hasSystem(sys)) {
            return ResponseEntity.status(HttpStatus.NOT_FOUND).body(Map.of("error", "unknown mock system: " + sys));
        }
        boolean disabled = sourceSystemRepository.findByCode(sys)
                .map(s -> "DISABLED".equals(s.getStatus()))
                .orElse(false);
        if (disabled) {
            return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE).body(Map.of("error", sys + " is disabled"));
        }
        return null;
    }

    @GetMapping("/__ping")
    public ResponseEntity<Object> ping(@PathVariable String sys) {
        ResponseEntity<Object> gate = unavailableIfDisabled(sys);
        if (gate != null) {
            return gate;
        }
        return ResponseEntity.ok(Map.of("system", sys, "ok", true, "collections", mockDataService.collections(sys)));
    }

    @GetMapping("/{collection}")
    public ResponseEntity<Object> list(@PathVariable String sys, @PathVariable String collection,
                                       @RequestParam(required = false) Map<String, String> query) {
        ResponseEntity<Object> gate = unavailableIfDisabled(sys);
        if (gate != null) {
            return gate;
        }
        List<Map<String, Object>> records = mockDataService.records(sys, collection);
        if (query != null && !query.isEmpty()) {
            records = records.stream()
                    .filter(r -> query.entrySet().stream()
                            .allMatch(e -> String.valueOf(r.get(e.getKey())).equals(e.getValue())))
                    .toList();
        }
        return ResponseEntity.ok(records);
    }

    @GetMapping("/{collection}/{id}")
    public ResponseEntity<Object> byId(@PathVariable String sys, @PathVariable String collection,
                                       @PathVariable String id) {
        ResponseEntity<Object> gate = unavailableIfDisabled(sys);
        if (gate != null) {
            return gate;
        }
        return mockDataService.byId(sys, collection, id)
                .<ResponseEntity<Object>>map(ResponseEntity::ok)
                .orElse(ResponseEntity.status(HttpStatus.NOT_FOUND).body(Map.of("error", "not found: " + id)));
    }
}
