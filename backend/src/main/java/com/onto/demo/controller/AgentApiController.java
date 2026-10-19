package com.onto.demo.controller;

import com.onto.demo.common.ResultVO;
import com.onto.demo.service.ObjectQueryService;
import lombok.RequiredArgsConstructor;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.Map;

/**
 * agent 视角只读 API：返回带血缘元数据的对象 JSON——演示「本体是 agent 的取数面」。
 */
@RestController
@RequestMapping("/api/ontology")
@RequiredArgsConstructor
public class AgentApiController {

    private final ObjectQueryService objectQueryService;

    @GetMapping("/objects/{type}/{ontologyId}")
    public ResultVO<Map<String, Object>> get(@PathVariable String type, @PathVariable String ontologyId,
                                             @RequestHeader(value = "X-Onto-Role", required = false) String role) {
        return ResultVO.ok(objectQueryService.agentView(type, ontologyId, role));
    }
}
