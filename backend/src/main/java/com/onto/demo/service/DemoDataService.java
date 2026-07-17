package com.onto.demo.service;

import com.onto.demo.common.BizException;
import com.onto.demo.entity.LinkDef;
import com.onto.demo.entity.ObjectTypeDef;
import com.onto.demo.entity.PropertyDef;
import com.onto.demo.entity.SourceSystem;
import com.onto.demo.entity.SyncTask;
import com.onto.demo.repository.ObjectTypeDefRepository;
import com.onto.demo.repository.SourceSystemRepository;
import com.onto.demo.repository.SyncTaskRepository;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 「客户催货」示例模型一键加载：Customer / SalesOrder / OrderLine 三对象 +
 * 三种属性 mode + 两条关系 + 四个同步任务。等价于在建模工作台手工操作一遍，
 * 供快速演示；从零建模的路径依然完整可用。
 */
@Service
@RequiredArgsConstructor
public class DemoDataService {

    private final ObjectTypeDefRepository objectTypeRepo;
    private final SourceSystemRepository sourceRepo;
    private final SyncTaskRepository syncTaskRepo;
    private final ModelingService modelingService;

    @Transactional
    public Map<String, Object> loadExample() {
        if (objectTypeRepo.findByApiName("Customer").isPresent()) {
            throw new BizException("示例模型已加载过（Customer 已存在）");
        }
        SourceSystem crm = source("crm");
        SourceSystem erp = source("erp");
        SourceSystem oms = source("oms");
        SourceSystem wms = source("wms");

        // ---- Customer：BORROW CRM ----
        ObjectTypeDef customer = type("Customer", "客户", "BORROW", crm.getId(), "crm_id", null,
                "企业客户主数据。本体主键借用 CRM 的 crm_id（CRM 是客户的出生地/权威源）。");
        prop(customer, "name", "客户名称", "STRING", crm.getId(), "name", true, 1);
        prop(customer, "short_name", "客户简称", "STRING", crm.getId(), "short_name", false, 2);
        prop(customer, "tax_no", "统一社会信用代码", "STRING", crm.getId(), "tax_no", false, 3);
        prop(customer, "contact", "主要联系人", "STRING", crm.getId(), "contact", false, 4);
        prop(customer, "level", "客户分级", "STRING", crm.getId(), "level", false, 5);
        prop(customer, "credit_hold", "信用冻结", "BOOL", crm.getId(), "credit_hold", false, 6);
        prop(customer, "payment_terms", "付款条件", "STRING", erp.getId(), "payment_terms", false, 7);
        prop(customer, "credit_limit", "信用额度", "MONEY", erp.getId(), "credit_limit", false, 8);
        prop(customer, "balance", "应收余额", "MONEY", erp.getId(), "balance", false, 9);

        // ---- SalesOrder：BORROW OMS，status 为带码表的枚举 ----
        ObjectTypeDef order = type("SalesOrder", "销售订单", "BORROW", oms.getId(), "order_no", null,
                "客户销售订单，主键借用 OMS 订单号。");
        prop(order, "cust_code", "客户编码(ERP)", "STRING", oms.getId(), "cust_code", true, 1);
        PropertyDef status = prop(order, "status", "订单状态", "ENUM", oms.getId(), "status", true, 2);
        Map<String, Object> codeMap = new LinkedHashMap<>();
        codeMap.put("10", "已创建");
        codeMap.put("20", "已确认");
        codeMap.put("30", "拣货中");
        codeMap.put("40", "已发货");
        codeMap.put("50", "已签收");
        status.setTransformConfig(Map.of("code_map", codeMap, "unknown_policy", "ALERT"));
        modelingService.updateProp(status.getId(), status);
        prop(order, "amount", "订单金额", "MONEY", oms.getId(), "amount", false, 3);
        prop(order, "order_date", "下单日期", "DATE", oms.getId(), "order_date", false, 4);
        prop(order, "promised_date", "承诺交期", "DATE", oms.getId(), "promised_date", false, 5);
        link(order, customer, "customer", "所属客户", "N:1",
                Map.of("from_prop", "cust_code", "via", "alias", "alias_system", "erp"));

        // ---- OrderLine：三种 mode 齐活（物化 / 派生 / 虚拟） ----
        ObjectTypeDef line = type("OrderLine", "订单行", "BORROW", oms.getId(), "line_id", null,
                "订单行。含派生金额与 WMS 实时可用库存（虚拟穿透，不落库）。");
        prop(line, "order_no", "订单号", "STRING", oms.getId(), "order_no", true, 1);
        prop(line, "sku", "物料编码", "STRING", oms.getId(), "sku", true, 2);
        prop(line, "product_name", "品名", "STRING", oms.getId(), "product_name", false, 3);
        prop(line, "qty", "数量", "INT", oms.getId(), "qty", true, 4);
        prop(line, "unit_price", "单价", "MONEY", oms.getId(), "unit_price", false, 5);

        PropertyDef lineAmount = newProp(line, "line_amount", "行金额", "DECIMAL", "DERIVED", 6);
        lineAmount.setDeriveFormula("qty * unit_price");
        modelingService.createProp(line.getId(), lineAmount);

        PropertyDef stock = newProp(line, "available_stock", "可用库存(实时)", "INT", "VIRTUAL", 7);
        stock.setSourceSystemId(wms.getId());
        stock.setResolverConfig(Map.of(
                "call", "/stock/{sku}",
                "extract", "$.available",
                "cache_ttl_s", 30,
                "on_error", "LAST_KNOWN"));
        stock.setFreshnessSlaS(30);
        modelingService.createProp(line.getId(), stock);

        PropertyDef gap = newProp(line, "stock_gap", "库存缺口", "DECIMAL", "DERIVED", 8);
        gap.setDeriveFormula("available_stock - qty");
        modelingService.createProp(line.getId(), gap);

        link(line, order, "order", "所属订单", "N:1",
                Map.of("from_prop", "order_no", "via", "direct"));

        // ---- 发布三个对象类型 ----
        for (ObjectTypeDef t : List.of(customer, order, line)) {
            Map<String, Object> pub = modelingService.publish(t.getId());
            if (!Boolean.TRUE.equals(pub.get("ok"))) {
                throw new BizException("示例模型发布未通过: " + pub.get("problems"));
            }
        }

        // ---- 同步任务 ----
        task(customer, crm, Map.of(
                "collection", "customers",
                "record_key_field", "crm_id",
                "alias_fields", List.of(
                        Map.of("field", "short_name", "alias_system", "shortname"),
                        Map.of("field", "name", "alias_system", "fullname"))));
        task(customer, erp, Map.of(
                "collection", "customers",
                "record_key_field", "erp_id",
                "match", Map.of(
                        "strong", List.of(Map.of("prop", "tax_no", "field", "tax_no")),
                        "fuzzy", Map.of("prop", "name", "field", "name", "threshold", 0.6))));
        task(order, oms, Map.of("collection", "orders", "record_key_field", "order_no"));
        task(line, oms, Map.of("collection", "order_lines", "record_key_field", "line_id"));

        return Map.of(
                "object_types", List.of("Customer", "SalesOrder", "OrderLine"),
                "sync_tasks", 4,
                "message", "示例模型已加载并发布。请到「同步与质量监控」页依次触发同步：Customer×CRM → Customer×ERP → SalesOrder×OMS → OrderLine×OMS");
    }

    /** 复位演示数据：删除全部对象类型（属性/关系/对象/别名/候选/任务/告警级联清除），恢复源系统状态 */
    @Transactional
    public Map<String, Object> reset() {
        objectTypeRepo.deleteAll();
        for (SourceSystem s : sourceRepo.findAll()) {
            s.setStatus("ACTIVE");
            s.setProbeOk(null);
            s.setLastProbeAt(null);
            sourceRepo.save(s);
        }
        return Map.of("message", "演示数据已复位（元数据/对象/身份/运行记录全部清除，源系统恢复 ACTIVE）");
    }

    private SourceSystem source(String code) {
        return sourceRepo.findByCode(code).orElseThrow(() -> new BizException("源系统未注册: " + code));
    }

    private ObjectTypeDef type(String apiName, String displayName, String pkStrategy, Long pkSourceSystemId,
                               String pkSourceField, String pkPrefix, String description) {
        ObjectTypeDef t = new ObjectTypeDef();
        t.setApiName(apiName);
        t.setDisplayName(displayName);
        t.setPkStrategy(pkStrategy);
        t.setPkSourceSystemId(pkSourceSystemId);
        t.setPkSourceField(pkSourceField);
        t.setPkPrefix(pkPrefix);
        t.setDescription(description);
        return modelingService.createType(t);
    }

    private PropertyDef newProp(ObjectTypeDef type, String apiName, String displayName, String dataType,
                                String mode, int sortOrder) {
        PropertyDef p = new PropertyDef();
        p.setObjectTypeId(type.getId());
        p.setApiName(apiName);
        p.setDisplayName(displayName);
        p.setDataType(dataType);
        p.setMode(mode);
        p.setSortOrder(sortOrder);
        return p;
    }

    private PropertyDef prop(ObjectTypeDef type, String apiName, String displayName, String dataType,
                             Long sourceSystemId, String sourceField, boolean required, int sortOrder) {
        PropertyDef p = newProp(type, apiName, displayName, dataType, "MATERIALIZED", sortOrder);
        p.setSourceSystemId(sourceSystemId);
        p.setSourceField(sourceField);
        p.setIsRequired(required);
        return modelingService.createProp(type.getId(), p);
    }

    private void link(ObjectTypeDef from, ObjectTypeDef to, String apiName, String displayName,
                      String cardinality, Map<String, Object> joinRule) {
        LinkDef l = new LinkDef();
        l.setApiName(apiName);
        l.setDisplayName(displayName);
        l.setFromObjectTypeId(from.getId());
        l.setToObjectTypeId(to.getId());
        l.setCardinality(cardinality);
        l.setJoinRule(joinRule);
        modelingService.createLink(l);
    }

    private void task(ObjectTypeDef type, SourceSystem source, Map<String, Object> config) {
        SyncTask t = new SyncTask();
        t.setObjectTypeId(type.getId());
        t.setSourceSystemId(source.getId());
        t.setConfig(config);
        syncTaskRepo.save(t);
    }
}
