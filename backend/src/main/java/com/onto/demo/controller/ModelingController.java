package com.onto.demo.controller;

import com.onto.demo.common.ResultVO;
import com.onto.demo.entity.LinkDef;
import com.onto.demo.entity.ObjectTypeDef;
import com.onto.demo.entity.PropertyDef;
import com.onto.demo.service.DeriveService;
import com.onto.demo.service.ModelingService;
import com.onto.demo.service.VirtualResolverService;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * 本体建模工作台接口。
 */
@RestController
@RequestMapping("/api")
@RequiredArgsConstructor
public class ModelingController {

    private final ModelingService modelingService;
    private final VirtualResolverService resolverService;
    private final DeriveService deriveService;

    // ---------- 对象类型 ----------

    @GetMapping("/object-types")
    public ResultVO<List<ObjectTypeDef>> listTypes() {
        return ResultVO.ok(modelingService.listTypes());
    }

    @PostMapping("/object-types")
    public ResultVO<ObjectTypeDef> createType(@Valid @RequestBody ObjectTypeDef body) {
        return ResultVO.ok(modelingService.createType(body));
    }

    @GetMapping("/object-types/{id}")
    public ResultVO<ObjectTypeDef> getType(@PathVariable Long id) {
        return ResultVO.ok(modelingService.getType(id));
    }

    @PutMapping("/object-types/{id}")
    public ResultVO<ObjectTypeDef> updateType(@PathVariable Long id, @RequestBody ObjectTypeDef body) {
        return ResultVO.ok(modelingService.updateType(id, body));
    }

    @DeleteMapping("/object-types/{id}")
    public ResultVO<Void> deleteType(@PathVariable Long id) {
        modelingService.deleteType(id);
        return ResultVO.ok();
    }

    /** 发布：完整性校验通过才 DRAFT→ACTIVE，否则逐条返回问题 */
    @PostMapping("/object-types/{id}/publish")
    public ResultVO<Map<String, Object>> publish(@PathVariable Long id) {
        return ResultVO.ok(modelingService.publish(id));
    }

    @GetMapping("/object-types/{id}/validate")
    public ResultVO<List<String>> validate(@PathVariable Long id) {
        return ResultVO.ok(modelingService.validate(modelingService.getType(id)));
    }

    // ---------- 属性 ----------

    @GetMapping("/object-types/{id}/properties")
    public ResultVO<List<PropertyDef>> listProps(@PathVariable Long id) {
        return ResultVO.ok(modelingService.listProps(id));
    }

    @PostMapping("/object-types/{id}/properties")
    public ResultVO<PropertyDef> createProp(@PathVariable Long id, @Valid @RequestBody PropertyDef body) {
        return ResultVO.ok(modelingService.createProp(id, body));
    }

    @PutMapping("/properties/{propId}")
    public ResultVO<PropertyDef> updateProp(@PathVariable Long propId, @RequestBody PropertyDef body) {
        return ResultVO.ok(modelingService.updateProp(propId, body));
    }

    @DeleteMapping("/properties/{propId}")
    public ResultVO<Void> deleteProp(@PathVariable Long propId) {
        modelingService.deleteProp(propId);
        return ResultVO.ok();
    }

    /** 码表映射编辑器左列：源系统实际出现过的码值 */
    @GetMapping("/properties/{propId}/observed-values")
    public ResultVO<Set<String>> observedValues(@PathVariable Long propId) {
        return ResultVO.ok(modelingService.observedValues(propId));
    }

    // ---------- 关系 ----------

    @GetMapping("/object-types/{id}/links")
    public ResultVO<List<LinkDef>> listLinks(@PathVariable Long id) {
        return ResultVO.ok(modelingService.listLinks(id));
    }

    @PostMapping("/links")
    public ResultVO<LinkDef> createLink(@Valid @RequestBody LinkDef body) {
        return ResultVO.ok(modelingService.createLink(body));
    }

    @DeleteMapping("/links/{id}")
    public ResultVO<Void> deleteLink(@PathVariable Long id) {
        modelingService.deleteLink(id);
        return ResultVO.ok();
    }

    // ---------- 试跑 ----------

    /** 虚拟属性「试跑一次」：现场穿透并返回原始返回与提取结果 */
    @PostMapping("/resolver/test")
    @SuppressWarnings("unchecked")
    public ResultVO<Map<String, Object>> testResolver(@RequestBody Map<String, Object> body) {
        Long sourceSystemId = Long.valueOf(String.valueOf(body.get("source_system_id")));
        Map<String, Object> resolverConfig = (Map<String, Object>) body.get("resolver_config");
        Map<String, Object> sampleParams = body.get("sample_params") instanceof Map
                ? (Map<String, Object>) body.get("sample_params") : Map.of();
        return ResultVO.ok(resolverService.testRun(sourceSystemId, resolverConfig, sampleParams));
    }

    /** 派生公式用样例数据试算 */
    @PostMapping("/derive/test")
    @SuppressWarnings("unchecked")
    public ResultVO<Map<String, Object>> testDerive(@RequestBody Map<String, Object> body) {
        String formula = String.valueOf(body.get("formula"));
        Map<String, Object> vars = body.get("vars") instanceof Map
                ? (Map<String, Object>) body.get("vars") : Map.of();
        try {
            return ResultVO.ok(Map.of("ok", true, "value", deriveService.evaluate(formula, vars),
                    "dependencies", deriveService.dependencies(formula)));
        } catch (IllegalArgumentException e) {
            return ResultVO.ok(Map.of("ok", false, "error", e.getMessage(),
                    "dependencies", deriveService.dependencies(formula)));
        }
    }
}
