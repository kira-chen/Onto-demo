package com.onto.demo.controller;

import com.onto.demo.common.ResultVO;
import com.onto.demo.service.DemoDataService;
import lombok.RequiredArgsConstructor;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.Map;

@RestController
@RequestMapping("/api/demo")
@RequiredArgsConstructor
public class DemoController {

    private final DemoDataService demoDataService;

    /** 一键加载「客户催货」示例模型（等价于在建模工作台手工建一遍） */
    @PostMapping("/load-example")
    public ResultVO<Map<String, Object>> loadExample() {
        return ResultVO.ok(demoDataService.loadExample());
    }

    /** 复位演示数据：清空全部建模与运行数据，恢复源系统 */
    @PostMapping("/reset")
    public ResultVO<Map<String, Object>> reset() {
        return ResultVO.ok(demoDataService.reset());
    }
}
