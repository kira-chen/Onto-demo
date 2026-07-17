package com.onto.demo.service;

import com.github.benmanes.caffeine.cache.Cache;
import com.github.benmanes.caffeine.cache.Caffeine;
import com.github.benmanes.caffeine.cache.Expiry;
import com.jayway.jsonpath.JsonPath;
import com.onto.demo.common.BizException;
import com.onto.demo.entity.PropertyDef;
import com.onto.demo.entity.SourceSystem;
import com.onto.demo.entity.VirtualFetchLog;
import com.onto.demo.repository.SourceSystemRepository;
import com.onto.demo.repository.VirtualFetchLogRepository;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.web.client.RestClient;

import java.time.OffsetDateTime;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 虚拟属性穿透：按 resolver_config 现场调 mock 源，Caffeine 短缓存，零落库。
 * 失败按 on_error 策略降级（LAST_KNOWN 返回最后成功值）。
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class VirtualResolverService {

    private static final Pattern PLACEHOLDER = Pattern.compile("\\{([A-Za-z0-9_]+)}");

    private final RestClient selfRestClient;
    private final SourceSystemRepository sourceSystemRepository;
    private final VirtualFetchLogRepository fetchLogRepository;

    private record CacheEntry(Object value, Object raw, OffsetDateTime fetchedAt, long ttlSeconds) {
    }

    private final Cache<String, CacheEntry> cache = Caffeine.newBuilder()
            .maximumSize(10_000)
            .expireAfter(new Expiry<String, CacheEntry>() {
                @Override
                public long expireAfterCreate(String key, CacheEntry entry, long currentTime) {
                    return TimeUnit.SECONDS.toNanos(entry.ttlSeconds());
                }

                @Override
                public long expireAfterUpdate(String key, CacheEntry entry, long currentTime, long currentDuration) {
                    return TimeUnit.SECONDS.toNanos(entry.ttlSeconds());
                }

                @Override
                public long expireAfterRead(String key, CacheEntry entry, long currentTime, long currentDuration) {
                    return currentDuration;
                }
            })
            .build();

    /** 最后成功值（LAST_KNOWN 降级用），进程内保留 */
    private final Map<String, CacheEntry> lastKnown = new ConcurrentHashMap<>();

    /**
     * 解析一个对象实例的虚拟属性值。
     *
     * @return {status: OK|DEGRADED|UNAVAILABLE, value, raw, fetched_at, cache_hit, source, error?}
     */
    public Map<String, Object> resolve(PropertyDef prop, String ontologyId, Map<String, Object> objectProps,
                                       boolean forceRefresh) {
        Map<String, Object> cfg = prop.getResolverConfig();
        if (cfg == null) {
            throw new BizException("虚拟属性 " + prop.getApiName() + " 缺少 resolver_config");
        }
        String key = prop.getId() + ":" + ontologyId;
        long ttl = cfg.get("cache_ttl_s") == null ? 30 : Long.parseLong(String.valueOf(cfg.get("cache_ttl_s")));

        if (!forceRefresh) {
            CacheEntry hit = cache.getIfPresent(key);
            if (hit != null) {
                logFetch(prop.getId(), ontologyId, 0, true, true);
                return result("OK", hit, true, null);
            }
        }

        SourceSystem source = sourceSystemRepository.findById(prop.getSourceSystemId())
                .orElseThrow(() -> new BizException("虚拟属性来源系统不存在"));
        String path = renderPath(String.valueOf(cfg.get("call")), ontologyId, objectProps);
        long begin = System.currentTimeMillis();
        try {
            String body = selfRestClient.get().uri(source.getBaseUrl() + path).retrieve().body(String.class);
            Object raw = JsonPath.parse(body).json();
            Object value = cfg.get("extract") == null ? raw
                    : JsonPath.read(body, String.valueOf(cfg.get("extract")));
            CacheEntry entry = new CacheEntry(value, raw, OffsetDateTime.now(), ttl);
            cache.put(key, entry);
            lastKnown.put(key, entry);
            logFetch(prop.getId(), ontologyId, (int) (System.currentTimeMillis() - begin), false, true);
            return result("OK", entry, false, null);
        } catch (Exception e) {
            logFetch(prop.getId(), ontologyId, (int) (System.currentTimeMillis() - begin), false, false);
            log.warn("虚拟属性穿透失败 prop={} ontologyId={}: {}", prop.getApiName(), ontologyId, e.getMessage());
            String onError = String.valueOf(cfg.getOrDefault("on_error", "LAST_KNOWN"));
            CacheEntry last = lastKnown.get(key);
            if ("LAST_KNOWN".equals(onError) && last != null) {
                return result("DEGRADED", last, false, e.getMessage());
            }
            Map<String, Object> r = new LinkedHashMap<>();
            r.put("status", "UNAVAILABLE");
            r.put("value", null);
            r.put("error", e.getMessage());
            return r;
        }
    }

    /** 建模工作台「试跑一次」：临时 resolver 配置 + 样例参数，返回原始返回与提取结果 */
    public Map<String, Object> testRun(Long sourceSystemId, Map<String, Object> resolverConfig,
                                       Map<String, Object> sampleParams) {
        SourceSystem source = sourceSystemRepository.findById(sourceSystemId)
                .orElseThrow(() -> new BizException("来源系统不存在"));
        String path = renderPath(String.valueOf(resolverConfig.get("call")),
                String.valueOf(sampleParams.getOrDefault("ontology_id", "")), sampleParams);
        long begin = System.currentTimeMillis();
        String body = selfRestClient.get().uri(source.getBaseUrl() + path).retrieve().body(String.class);
        Map<String, Object> r = new LinkedHashMap<>();
        r.put("url", source.getBaseUrl() + path);
        r.put("latency_ms", System.currentTimeMillis() - begin);
        r.put("raw", JsonPath.parse(body).json());
        if (resolverConfig.get("extract") != null) {
            r.put("extracted", JsonPath.read(body, String.valueOf(resolverConfig.get("extract"))));
        }
        return r;
    }

    /** 路径模板渲染：{sku} 取对象属性，{ontology_id} 取本体主键 */
    private String renderPath(String template, String ontologyId, Map<String, Object> props) {
        Matcher m = PLACEHOLDER.matcher(template);
        StringBuilder sb = new StringBuilder();
        while (m.find()) {
            String name = m.group(1);
            Object v = "ontology_id".equals(name) ? ontologyId : props.get(name);
            if (v == null) {
                throw new BizException("resolver 路径参数无值: " + name);
            }
            m.appendReplacement(sb, Matcher.quoteReplacement(String.valueOf(v)));
        }
        m.appendTail(sb);
        return sb.toString();
    }

    private Map<String, Object> result(String status, CacheEntry entry, boolean cacheHit, String error) {
        Map<String, Object> r = new LinkedHashMap<>();
        r.put("status", status);
        r.put("value", entry.value());
        r.put("fetched_at", entry.fetchedAt());
        r.put("cache_hit", cacheHit);
        if (error != null) {
            r.put("error", error);
        }
        return r;
    }

    private void logFetch(Long propId, String ontologyId, int latencyMs, boolean cacheHit, boolean success) {
        VirtualFetchLog logRow = new VirtualFetchLog();
        logRow.setPropertyDefId(propId);
        logRow.setOntologyId(ontologyId);
        logRow.setLatencyMs(latencyMs);
        logRow.setCacheHit(cacheHit);
        logRow.setSuccess(success);
        fetchLogRepository.save(logRow);
    }
}
