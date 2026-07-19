package com.onto.demo.service;

import com.onto.demo.common.BizException;
import com.onto.demo.entity.SourceSystem;
import com.onto.demo.mock.MockDataService;
import com.onto.demo.repository.SourceSystemRepository;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.web.client.RestClient;

import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

@Slf4j
@Service
@RequiredArgsConstructor
public class SourceSystemService {

    private final SourceSystemRepository repository;
    private final com.onto.demo.repository.PropertyDefRepository propertyRepo;
    private final com.onto.demo.repository.ObjectTypeDefRepository objectTypeRepo;
    private final com.onto.demo.repository.SyncTaskRepository syncTaskRepo;
    private final MockDataService mockDataService;
    private final RestClient selfRestClient;

    public List<SourceSystem> list() {
        return repository.findAll();
    }

    public SourceSystem create(SourceSystem s) {
        repository.findByCode(s.getCode()).ifPresent(x -> {
            throw new BizException("源系统 code 已存在: " + s.getCode());
        });
        return repository.save(s);
    }

    public SourceSystem update(Long id, SourceSystem patch) {
        SourceSystem s = get(id);
        if (patch.getName() != null) {
            s.setName(patch.getName());
        }
        if (patch.getBaseUrl() != null) {
            s.setBaseUrl(patch.getBaseUrl());
        }
        if (patch.getStatus() != null) {
            s.setStatus(patch.getStatus());
        }
        s.setUpdatedAt(OffsetDateTime.now());
        return repository.save(s);
    }

    public SourceSystem get(Long id) {
        return repository.findById(id).orElseThrow(() -> new BizException("源系统不存在: " + id));
    }

    /** 移除数据来源。仍被字段/编号规则/同步任务引用时拒绝，并说明去处 */
    public void delete(Long id) {
        SourceSystem s = get(id);
        List<String> usedBy = new java.util.ArrayList<>();
        long props = propertyRepo.countBySourceSystemId(id);
        if (props > 0) {
            usedBy.add(props + " 个字段的数据来自它");
        }
        long pks = objectTypeRepo.countByPkSourceSystemId(id);
        if (pks > 0) {
            usedBy.add(pks + " 个业务对象的编号沿用它");
        }
        long tasks = syncTaskRepo.countBySourceSystemId(id);
        if (tasks > 0) {
            usedBy.add(tasks + " 个同步任务在从它抓数");
        }
        if (!usedBy.isEmpty()) {
            throw new BizException("「" + s.getName() + "」还在被使用（" + String.join("、", usedBy)
                    + "）。先删掉相关的业务对象/字段/任务，或用「清空重来」整体复位。");
        }
        repository.deleteById(id);
    }

    /** 连通性探测：真实 HTTP 调 mock 源 __ping，回写探测结果 */
    public Map<String, Object> probe(Long id) {
        SourceSystem s = get(id);
        Map<String, Object> r = new LinkedHashMap<>();
        long begin = System.currentTimeMillis();
        boolean ok;
        String detail;
        try {
            String body = selfRestClient.get().uri(s.getBaseUrl() + "/__ping").retrieve().body(String.class);
            ok = true;
            detail = body;
        } catch (Exception e) {
            ok = false;
            detail = e.getMessage();
        }
        s.setProbeOk(ok);
        s.setLastProbeAt(OffsetDateTime.now());
        repository.save(s);
        r.put("ok", ok);
        r.put("latency_ms", System.currentTimeMillis() - begin);
        r.put("detail", detail);
        return r;
    }

    /** 源系统的集合清单 + 字段 + 样例记录，供建模工作台源字段下拉与预览 */
    public List<Map<String, Object>> collections(Long id) {
        SourceSystem s = get(id);
        List<Map<String, Object>> result = new ArrayList<>();
        for (String coll : mockDataService.collections(s.getCode())) {
            Map<String, Object> item = new LinkedHashMap<>();
            item.put("name", coll);
            item.put("key_field", mockDataService.keyField(s.getCode(), coll));
            item.put("fields", mockDataService.fields(s.getCode(), coll));
            List<Map<String, Object>> records = mockDataService.records(s.getCode(), coll);
            item.put("sample", records.subList(0, Math.min(3, records.size())));
            item.put("total", records.size());
            result.add(item);
        }
        return result;
    }
}
