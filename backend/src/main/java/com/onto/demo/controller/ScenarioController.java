package com.onto.demo.controller;

import com.onto.demo.common.ResultVO;
import com.onto.demo.scenario.ScenarioService;
import lombok.RequiredArgsConstructor;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.Map;

/**
 * 场景包管理：系统功能与业务场景数据解耦的入口。
 * AI 从原始场景数据抽象出场景包 JSON 后，经 import-json 一次调用配入系统。
 */
@RestController
@RequestMapping("/api/scenarios")
@RequiredArgsConstructor
public class ScenarioController {

    private final ScenarioService scenarioService;

    @GetMapping
    public ResultVO<List<Map<String, Object>>> list() {
        return ResultVO.ok(scenarioService.list());
    }

    /** 导入已注册的场景包（内置或此前上传的） */
    @PostMapping("/{code}/import")
    public ResultVO<Map<String, Object>> importScenario(@PathVariable String code) {
        return ResultVO.ok(scenarioService.importScenario(code));
    }

    /** 运行时导入完整场景包 JSON（集合记录必须内联在 records 里） */
    @PostMapping("/import-json")
    public ResultVO<Map<String, Object>> importJson(@RequestBody Map<String, Object> def) {
        return ResultVO.ok(scenarioService.importJson(def));
    }
}
