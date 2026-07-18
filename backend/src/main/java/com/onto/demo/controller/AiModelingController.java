package com.onto.demo.controller;

import com.onto.demo.aimodeling.AiModelingService;
import com.onto.demo.common.ResultVO;
import com.onto.demo.entity.ModelDraft;
import lombok.RequiredArgsConstructor;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.Map;

/**
 * AI 建模工作区（独立模块）：数据样例 → AI 生成模型草稿 → 人工修改 → 一键发布为业务对象。
 */
@RestController
@RequestMapping("/api/ai-modeling")
@RequiredArgsConstructor
public class AiModelingController {

    private final AiModelingService service;

    @GetMapping("/status")
    public ResultVO<Map<String, Object>> status() {
        return ResultVO.ok(service.status());
    }

    @GetMapping("/drafts")
    public ResultVO<List<Map<String, Object>>> list() {
        return ResultVO.ok(service.list());
    }

    @PostMapping("/drafts")
    public ResultVO<ModelDraft> create(@RequestBody(required = false) Map<String, Object> body) {
        String name = body == null ? null : (String) body.get("name");
        return ResultVO.ok(service.create(name));
    }

    @GetMapping("/drafts/{id}")
    public ResultVO<ModelDraft> get(@PathVariable Long id) {
        return ResultVO.ok(service.get(id));
    }

    /** 保存材料 / 人工修改后的模型草稿 */
    @PutMapping("/drafts/{id}")
    public ResultVO<ModelDraft> update(@PathVariable Long id, @RequestBody Map<String, Object> body) {
        return ResultVO.ok(service.update(id, body));
    }

    @DeleteMapping("/drafts/{id}")
    public ResultVO<Void> delete(@PathVariable Long id) {
        service.delete(id);
        return ResultVO.ok();
    }

    /** 让 AI 根据材料生成模型草稿（含假设清单） */
    @PostMapping("/drafts/{id}/generate")
    public ResultVO<ModelDraft> generate(@PathVariable Long id) {
        return ResultVO.ok(service.generate(id));
    }

    /** 一键发布：草稿+材料数据 → 场景包导入通道 → 业务对象 */
    @PostMapping("/drafts/{id}/publish")
    public ResultVO<Map<String, Object>> publish(@PathVariable Long id) {
        return ResultVO.ok(service.publish(id));
    }
}
