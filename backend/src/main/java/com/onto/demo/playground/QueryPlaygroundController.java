package com.onto.demo.playground;

import com.onto.demo.common.BizException;
import com.onto.demo.common.ResultVO;
import lombok.RequiredArgsConstructor;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.Map;

/**
 * 查询体验（playground）接口：输入用户端真实业务 query，跑完整执行链路并返回每步输入/输出。
 * 仅做体验演示，不属于对外产品契约。
 */
@RestController
@RequestMapping("/api/playground")
@RequiredArgsConstructor
public class QueryPlaygroundController {

    private final QueryAgentService queryAgentService;

    @GetMapping("/status")
    public ResultVO<Map<String, Object>> status() {
        return ResultVO.ok(queryAgentService.status());
    }

    @PostMapping("/query")
    public ResultVO<Map<String, Object>> query(@RequestBody Map<String, String> body,
                                              @RequestHeader(value = "X-Onto-Role", required = false) String role) {
        String query = body == null ? null : body.get("query");
        if (query == null || query.isBlank()) {
            throw new BizException("请输入要体验的业务问题");
        }
        return ResultVO.ok(queryAgentService.run(query.trim(), role));
    }
}
