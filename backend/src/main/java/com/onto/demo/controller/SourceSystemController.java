package com.onto.demo.controller;

import com.onto.demo.common.ResultVO;
import com.onto.demo.entity.SourceSystem;
import com.onto.demo.service.SourceSystemService;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.Map;

@RestController
@RequestMapping("/api/source-systems")
@RequiredArgsConstructor
public class SourceSystemController {

    private final SourceSystemService service;

    @GetMapping
    public ResultVO<List<SourceSystem>> list() {
        return ResultVO.ok(service.list());
    }

    @PostMapping
    public ResultVO<SourceSystem> create(@Valid @RequestBody SourceSystem body) {
        return ResultVO.ok(service.create(body));
    }

    @PutMapping("/{id}")
    public ResultVO<SourceSystem> update(@PathVariable Long id, @RequestBody SourceSystem body) {
        return ResultVO.ok(service.update(id, body));
    }

    @PostMapping("/{id}/probe")
    public ResultVO<Map<String, Object>> probe(@PathVariable Long id) {
        return ResultVO.ok(service.probe(id));
    }

    /** 移除数据来源（仍被引用时拒绝并说明） */
    @org.springframework.web.bind.annotation.DeleteMapping("/{id}")
    public ResultVO<Void> delete(@PathVariable Long id) {
        service.delete(id);
        return ResultVO.ok();
    }

    @GetMapping("/{id}/collections")
    public ResultVO<List<Map<String, Object>>> collections(@PathVariable Long id) {
        return ResultVO.ok(service.collections(id));
    }
}
