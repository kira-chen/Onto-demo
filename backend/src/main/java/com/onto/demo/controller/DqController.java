package com.onto.demo.controller;

import com.onto.demo.common.ResultVO;
import com.onto.demo.service.DqService;
import lombok.RequiredArgsConstructor;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.Map;

@RestController
@RequestMapping("/api/dq-alerts")
@RequiredArgsConstructor
public class DqController {

    private final DqService dqService;

    @GetMapping
    public ResultVO<List<Map<String, Object>>> list(@RequestParam(required = false) String status) {
        return ResultVO.ok(dqService.list(status));
    }

    /** 补完码表后重放：码值可识别则关闭同类 OPEN 告警 */
    @PostMapping("/{id}/replay")
    public ResultVO<Map<String, Object>> replay(@PathVariable Long id) {
        return ResultVO.ok(dqService.replay(id));
    }
}
