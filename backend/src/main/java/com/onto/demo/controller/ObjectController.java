package com.onto.demo.controller;

import com.onto.demo.common.ResultVO;
import com.onto.demo.service.ObjectQueryService;
import lombok.RequiredArgsConstructor;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.Map;

/**
 * 对象浏览器接口。
 */
@RestController
@RequestMapping("/api")
@RequiredArgsConstructor
public class ObjectController {

    private final ObjectQueryService objectQueryService;

    @GetMapping("/objects/{type}")
    public ResultVO<Map<String, Object>> list(@PathVariable String type) {
        return ResultVO.ok(objectQueryService.list(type));
    }

    @GetMapping("/objects/{type}/{ontologyId}")
    public ResultVO<Map<String, Object>> detail(@PathVariable String type, @PathVariable String ontologyId) {
        return ResultVO.ok(objectQueryService.detail(type, ontologyId));
    }

    /** 虚拟属性强制刷新 */
    @PostMapping("/objects/{type}/{ontologyId}/refresh/{prop}")
    public ResultVO<Map<String, Object>> refresh(@PathVariable String type, @PathVariable String ontologyId,
                                                 @PathVariable String prop) {
        return ResultVO.ok(objectQueryService.refreshProperty(type, ontologyId, prop));
    }

    /** 检索框：任意叫法 → entity_alias 精确/模糊匹配 */
    @GetMapping("/search")
    public ResultVO<Map<String, Object>> search(@RequestParam String q) {
        return ResultVO.ok(objectQueryService.search(q));
    }
}
