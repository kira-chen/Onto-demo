package com.onto.demo.scenario;

import com.onto.demo.common.BizException;
import com.onto.demo.entity.LinkDef;
import com.onto.demo.entity.ObjectTypeDef;
import com.onto.demo.entity.PropertyDef;
import com.onto.demo.entity.SourceSystem;
import com.onto.demo.entity.SyncTask;
import com.onto.demo.repository.ObjectTypeDefRepository;
import com.onto.demo.repository.SourceSystemRepository;
import com.onto.demo.repository.SyncTaskRepository;
import com.onto.demo.service.ModelingService;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import static com.onto.demo.scenario.ScenarioStore.asList;
import static com.onto.demo.scenario.ScenarioStore.str;

/**
 * 场景包声明式导入：把「源系统 + 本体模型 + 同步任务」从 JSON 配入系统。
 * 系统功能（同步/归户/穿透/派生/DQ 引擎）与场景数据由此彻底解耦——
 * 换一个业务场景 = 换一份场景包，零代码改动。
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class ScenarioService {

    private final ScenarioStore store;
    private final SourceSystemRepository sourceRepo;
    private final ObjectTypeDefRepository objectTypeRepo;
    private final SyncTaskRepository syncTaskRepo;
    private final ModelingService modelingService;

    /** 导入已注册的场景包（内置或已上传） */
    @Transactional
    @SuppressWarnings("unchecked")
    public Map<String, Object> importScenario(String code) {
        Map<String, Object> def = store.get(code)
                .orElseThrow(() -> new BizException("场景包不存在: " + code));

        // 冲突检查：对象类型 api_name 全局唯一
        for (Object otObj : asList(def.get("object_types"))) {
            String apiName = str(((Map<String, Object>) otObj).get("api_name"));
            objectTypeRepo.findByApiName(apiName).ifPresent(x -> {
                throw new BizException("业务对象 " + apiName + " 已存在（这个场景可能已经装过了）。想重新装，请先「清空重来」。");
            });
        }

        // 1. 源系统 upsert（base_url 固定指向内嵌 mock）
        Map<String, SourceSystem> sysByCode = new LinkedHashMap<>();
        for (Object ssObj : asList(def.get("source_systems"))) {
            Map<String, Object> ss = (Map<String, Object>) ssObj;
            String sysCode = str(ss.get("code"));
            SourceSystem sys = sourceRepo.findByCode(sysCode).orElseGet(SourceSystem::new);
            sys.setCode(sysCode);
            sys.setName(str(ss.get("name")) == null ? sysCode : str(ss.get("name")));
            sys.setBaseUrl("/mock/" + sysCode);
            sys.setStatus("ACTIVE");
            sysByCode.put(sysCode, sourceRepo.save(sys));
        }

        // 2. 第一遍：对象类型 + 属性
        Map<String, ObjectTypeDef> typeByApiName = new LinkedHashMap<>();
        for (Object otObj : asList(def.get("object_types"))) {
            Map<String, Object> ot = (Map<String, Object>) otObj;
            ObjectTypeDef t = new ObjectTypeDef();
            t.setApiName(str(ot.get("api_name")));
            t.setDisplayName(str(ot.get("display_name")));
            t.setPkStrategy(str(ot.get("pk_strategy")));
            t.setPkSourceField(str(ot.get("pk_source_field")));
            t.setPkPrefix(str(ot.get("pk_prefix")));
            t.setDisplayProp(str(ot.get("display_prop")));
            t.setDescription(str(ot.get("description")));
            String pkSys = str(ot.get("pk_source_system"));
            if (pkSys != null) {
                t.setPkSourceSystemId(requireSys(sysByCode, pkSys, t.getApiName()).getId());
            }
            t = modelingService.createType(t);
            typeByApiName.put(t.getApiName(), t);

            int order = 0;
            for (Object pObj : asList(ot.get("properties"))) {
                Map<String, Object> p = (Map<String, Object>) pObj;
                PropertyDef prop = new PropertyDef();
                prop.setApiName(str(p.get("api_name")));
                prop.setDisplayName(str(p.get("display_name")));
                prop.setDataType(str(p.get("data_type")));
                prop.setMode(str(p.get("mode")));
                prop.setSourceField(str(p.get("source_field")));
                prop.setDeriveFormula(str(p.get("derive_formula")));
                prop.setResolverConfig((Map<String, Object>) p.get("resolver_config"));
                prop.setTransformConfig((Map<String, Object>) p.get("transform_config"));
                prop.setIsRequired(Boolean.TRUE.equals(p.get("is_required")));
                prop.setFreshnessSlaS(p.get("freshness_sla_s") == null ? null
                        : Integer.valueOf(String.valueOf(p.get("freshness_sla_s"))));
                prop.setSortOrder(p.get("sort_order") == null ? ++order
                        : Integer.valueOf(String.valueOf(p.get("sort_order"))));
                String pSys = str(p.get("source_system"));
                if (pSys != null) {
                    prop.setSourceSystemId(requireSys(sysByCode, pSys, prop.getApiName()).getId());
                }
                modelingService.createProp(t.getId(), prop);
            }
        }

        // 3. 第二遍：关系（to 可能引用后声明的类型）
        int linkCount = 0;
        for (Object otObj : asList(def.get("object_types"))) {
            Map<String, Object> ot = (Map<String, Object>) otObj;
            ObjectTypeDef from = typeByApiName.get(str(ot.get("api_name")));
            for (Object lObj : asList(ot.get("links"))) {
                Map<String, Object> l = (Map<String, Object>) lObj;
                String toName = str(l.get("to"));
                ObjectTypeDef to = typeByApiName.containsKey(toName) ? typeByApiName.get(toName)
                        : objectTypeRepo.findByApiName(toName)
                        .orElseThrow(() -> new BizException("关系目标类型不存在: " + toName));
                LinkDef link = new LinkDef();
                link.setApiName(str(l.get("api_name")));
                link.setDisplayName(str(l.get("display_name")));
                link.setFromObjectTypeId(from.getId());
                link.setToObjectTypeId(to.getId());
                link.setCardinality(str(l.get("cardinality")));
                link.setJoinRule((Map<String, Object>) l.get("join_rule"));
                modelingService.createLink(link);
                linkCount++;
            }
        }

        // 4. 同步任务
        int taskCount = 0;
        for (Object tObj : asList(def.get("sync_tasks"))) {
            Map<String, Object> tm = (Map<String, Object>) tObj;
            ObjectTypeDef type = typeByApiName.get(str(tm.get("object_type")));
            SourceSystem sys = sysByCode.get(str(tm.get("source_system")));
            if (type == null || sys == null) {
                throw new BizException("同步任务引用了未声明的对象类型或源系统: " + tm);
            }
            if (syncTaskRepo.findByObjectTypeIdAndSourceSystemId(type.getId(), sys.getId()).isEmpty()) {
                SyncTask task = new SyncTask();
                task.setObjectTypeId(type.getId());
                task.setSourceSystemId(sys.getId());
                task.setCronExpr(str(tm.get("cron_expr")));
                task.setConfig((Map<String, Object>) tm.get("config"));
                syncTaskRepo.save(task);
                taskCount++;
            }
        }

        // 5. 自动发布
        List<String> published = new ArrayList<>();
        if (!Boolean.FALSE.equals(def.get("auto_publish"))) {
            for (ObjectTypeDef t : typeByApiName.values()) {
                Map<String, Object> pub = modelingService.publish(t.getId());
                if (!Boolean.TRUE.equals(pub.get("ok"))) {
                    throw new BizException("场景包发布校验未通过 [" + t.getApiName() + "]: " + pub.get("problems"));
                }
                published.add(t.getApiName());
            }
        }

        log.info("场景包导入完成: {} types={} tasks={}", code, typeByApiName.keySet(), taskCount);
        Map<String, Object> r = new LinkedHashMap<>();
        r.put("scenario", code);
        r.put("source_systems", sysByCode.keySet());
        r.put("object_types", typeByApiName.keySet());
        r.put("links", linkCount);
        r.put("sync_tasks", taskCount);
        r.put("published", published);
        return r;
    }

    /** 运行时导入一份完整场景包 JSON（记录必须内联），持久化后立即配入系统 */
    public Map<String, Object> importJson(Map<String, Object> def) {
        store.saveImported(def);
        return importScenario(str(def.get("code")));
    }

    /** 复位演示数据：删除全部对象类型（属性/关系/对象/别名/候选/任务/告警级联），恢复源系统状态 */
    @Transactional
    public Map<String, Object> reset() {
        objectTypeRepo.deleteAll();
        for (SourceSystem s : sourceRepo.findAll()) {
            s.setStatus("ACTIVE");
            s.setProbeOk(null);
            s.setLastProbeAt(null);
            sourceRepo.save(s);
        }
        return Map.of("message", "已清空全部数据（业务对象、同步来的数据、叫法登记、处理记录），回到初始状态");
    }

    /** 场景包清单（附是否已导入：以首个对象类型是否存在判断） */
    @SuppressWarnings("unchecked")
    public List<Map<String, Object>> list() {
        List<Map<String, Object>> result = store.list();
        for (Map<String, Object> item : result) {
            boolean imported = store.get(String.valueOf(item.get("code")))
                    .map(def -> asList(def.get("object_types")).stream()
                            .anyMatch(ot -> objectTypeRepo
                                    .findByApiName(str(((Map<String, Object>) ot).get("api_name")))
                                    .isPresent()))
                    .orElse(false);
            item.put("imported", imported);
        }
        return result;
    }

    private SourceSystem requireSys(Map<String, SourceSystem> sysByCode, String code, String where) {
        SourceSystem s = sysByCode.get(code);
        if (s == null) {
            throw new BizException("引用了场景包未声明的源系统 " + code + "（位置: " + where + "）");
        }
        return s;
    }
}
