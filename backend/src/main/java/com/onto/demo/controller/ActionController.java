package com.onto.demo.controller;

import com.onto.demo.common.BizException;
import com.onto.demo.common.ResultVO;
import com.onto.demo.service.ActionService;
import lombok.RequiredArgsConstructor;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.Map;

/**
 * 动作层接口（动力层起步）：查询可用动作、执行动作、查对象的编辑历史。
 */
@RestController
@RequestMapping("/api")
@RequiredArgsConstructor
public class ActionController {

    private final ActionService actionService;

    /** 可用动作清单，可按对象类型过滤 */
    @GetMapping("/action-types")
    public ResultVO<List<Map<String, Object>>> list(@RequestParam(required = false) String objectType) {
        return ResultVO.ok(actionService.list(objectType));
    }

    /**
     * 执行动作。入参 {targets:[ontology_id...], object_set:{...}, params:{...}, performed_by}。
     * targets 与 object_set 至少给一个。
     */
    @SuppressWarnings("unchecked")
    @PostMapping("/actions/{apiName}/apply")
    public ResultVO<Map<String, Object>> apply(@PathVariable String apiName, @RequestBody Map<String, Object> body) {
        if (body == null) {
            throw new BizException("请求体为空");
        }
        List<String> targets = body.get("targets") instanceof List<?> l
                ? l.stream().map(String::valueOf).toList() : null;
        Map<String, Object> objectSet = body.get("object_set") instanceof Map<?, ?> m
                ? (Map<String, Object>) m : null;
        Map<String, Object> params = body.get("params") instanceof Map<?, ?> m
                ? (Map<String, Object>) m : Map.of();
        String performedBy = body.get("performed_by") == null ? "FDE" : String.valueOf(body.get("performed_by"));
        return ResultVO.ok(actionService.apply(apiName, targets, objectSet, params, performedBy));
    }

    /** 某对象的本体编辑历史（审计） */
    @GetMapping("/objects/{type}/{ontologyId}/edits")
    public ResultVO<List<Map<String, Object>>> edits(@PathVariable String type, @PathVariable String ontologyId) {
        return ResultVO.ok(actionService.editsOf(type, ontologyId));
    }
}
