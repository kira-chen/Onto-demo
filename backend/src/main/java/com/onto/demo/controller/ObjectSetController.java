package com.onto.demo.controller;

import com.onto.demo.common.BizException;
import com.onto.demo.common.ResultVO;
import com.onto.demo.service.ObjectQueryService;
import com.onto.demo.service.ObjectSetService;
import lombok.RequiredArgsConstructor;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/**
 * Object Set 接口：提交一份集合定义，返回求解后的对象集（分页 + 按角色脱敏）。
 */
@RestController
@RequestMapping("/api/object-sets")
@RequiredArgsConstructor
public class ObjectSetController {

    private static final int MAX_PAGE_SIZE = 200;

    private final ObjectSetService objectSetService;
    private final ObjectQueryService objectQueryService;

    @SuppressWarnings("unchecked")
    @PostMapping("/resolve")
    public ResultVO<Map<String, Object>> resolve(@RequestBody Map<String, Object> body,
                                                 @RequestHeader(value = "X-Onto-Role", required = false) String role) {
        if (body == null || !(body.get("definition") instanceof Map)) {
            throw new BizException("请提供 definition（对象集定义）");
        }
        int page = intOr(body.get("page"), 1);
        int size = intOr(body.get("size"), 20);
        if (page < 1) {
            throw new BizException("page 从 1 开始");
        }
        if (size < 1 || size > MAX_PAGE_SIZE) {
            throw new BizException("size 取值范围 1-" + MAX_PAGE_SIZE);
        }
        Map<String, Object> definition = (Map<String, Object>) body.get("definition");

        // 多态检索：{interface: X} 返回所有实现该接口的对象，按具体类型分组
        if (definition.get("interface") != null) {
            String ifaceName = String.valueOf(definition.get("interface"));
            List<Map<String, Object>> groups = new ArrayList<>();
            int total = 0;
            for (ObjectSetService.ResolvedSet g : objectSetService.resolveByInterface(ifaceName)) {
                Map<String, Object> rendered = objectQueryService.renderSet(
                        g.type(), new ArrayList<>(g.ontologyIds()), page, size, role);
                groups.add(rendered);
                total += g.ontologyIds().size();
            }
            Map<String, Object> r = new java.util.LinkedHashMap<>();
            r.put("mode", "INTERFACE");
            r.put("interface", ifaceName);
            r.put("total", total);
            r.put("groups", groups);
            return ResultVO.ok(r);
        }

        ObjectSetService.ResolvedSet set = objectSetService.resolve(definition);
        return ResultVO.ok(objectQueryService.renderSet(
                set.type(), new ArrayList<>(set.ontologyIds()), page, size, role));
    }

    private int intOr(Object v, int fallback) {
        if (v == null) {
            return fallback;
        }
        try {
            return Integer.parseInt(String.valueOf(v));
        } catch (NumberFormatException e) {
            throw new BizException("分页参数必须是整数: " + v);
        }
    }
}
