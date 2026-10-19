package com.onto.demo.controller;

import com.onto.demo.common.ResultVO;
import com.onto.demo.service.AccessPolicy;
import com.onto.demo.service.ObjectQueryService;
import lombok.RequiredArgsConstructor;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.Map;

/**
 * 对象浏览器接口。
 *
 * <p>查看角色由请求头 {@code X-Onto-Role} 传入（demo 无登录），缺省回落配置的 default-role；
 * 属性级脱敏统一由 {@link AccessPolicy} 判定，各入口不自行放行。
 */
@RestController
@RequestMapping("/api")
@RequiredArgsConstructor
public class ObjectController {

    private static final String ROLE_HEADER = "X-Onto-Role";

    private final ObjectQueryService objectQueryService;
    private final AccessPolicy accessPolicy;

    /** 角色清单（前端角色切换器数据源） */
    @GetMapping("/access/roles")
    public ResultVO<Map<String, Object>> roles() {
        return ResultVO.ok(accessPolicy.describe());
    }

    @GetMapping("/objects/{type}")
    public ResultVO<Map<String, Object>> list(@PathVariable String type,
                                              @RequestHeader(value = ROLE_HEADER, required = false) String role) {
        return ResultVO.ok(objectQueryService.list(type, role));
    }

    @GetMapping("/objects/{type}/{ontologyId}")
    public ResultVO<Map<String, Object>> detail(@PathVariable String type, @PathVariable String ontologyId,
                                                @RequestHeader(value = ROLE_HEADER, required = false) String role) {
        return ResultVO.ok(objectQueryService.detail(type, ontologyId, role));
    }

    /** 虚拟属性强制刷新 */
    @PostMapping("/objects/{type}/{ontologyId}/refresh/{prop}")
    public ResultVO<Map<String, Object>> refresh(@PathVariable String type, @PathVariable String ontologyId,
                                                 @PathVariable String prop,
                                                 @RequestHeader(value = ROLE_HEADER, required = false) String role) {
        return ResultVO.ok(objectQueryService.refreshProperty(type, ontologyId, prop, role));
    }

    /** 检索框：任意叫法 → entity_alias 精确/模糊匹配 */
    @GetMapping("/search")
    public ResultVO<Map<String, Object>> search(@RequestParam String q,
                                                @RequestHeader(value = ROLE_HEADER, required = false) String role) {
        return ResultVO.ok(objectQueryService.search(q, role));
    }
}
