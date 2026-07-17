package com.onto.demo.controller;

import com.onto.demo.common.ResultVO;
import com.onto.demo.scenario.ScenarioService;
import lombok.RequiredArgsConstructor;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.Map;

/**
 * 演示辅助（兼容入口）：示例模型加载已改为内置场景包导入。
 */
@RestController
@RequestMapping("/api/demo")
@RequiredArgsConstructor
public class DemoController {

    private static final String BUILTIN_SCENARIO = "customer-chasing";

    private final ScenarioService scenarioService;

    /** 一键加载「客户催货」内置场景包（等价于 POST /api/scenarios/customer-chasing/import） */
    @PostMapping("/load-example")
    public ResultVO<Map<String, Object>> loadExample() {
        return ResultVO.ok(scenarioService.importScenario(BUILTIN_SCENARIO));
    }

    /** 复位演示数据：清空全部建模与运行数据，恢复源系统 */
    @PostMapping("/reset")
    public ResultVO<Map<String, Object>> reset() {
        return ResultVO.ok(scenarioService.reset());
    }
}
