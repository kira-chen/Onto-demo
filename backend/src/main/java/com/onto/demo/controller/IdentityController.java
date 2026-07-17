package com.onto.demo.controller;

import com.onto.demo.common.ResultVO;
import com.onto.demo.entity.EntityAlias;
import com.onto.demo.service.IdentityService;
import lombok.RequiredArgsConstructor;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.Map;

/**
 * 身份对齐工作台接口。
 */
@RestController
@RequestMapping("/api/identity")
@RequiredArgsConstructor
public class IdentityController {

    private final IdentityService identityService;

    @GetMapping("/candidates")
    public ResultVO<List<Map<String, Object>>> candidates() {
        return ResultVO.ok(identityService.pendingCandidates());
    }

    /** 裁决：{accept: true|false, target_ontology_id?, decided_by} */
    @PostMapping("/candidates/{id}/decide")
    public ResultVO<Map<String, Object>> decide(@PathVariable Long id, @RequestBody Map<String, Object> body) {
        boolean accept = Boolean.TRUE.equals(body.get("accept"));
        String target = body.get("target_ontology_id") == null ? null : String.valueOf(body.get("target_ontology_id"));
        String decidedBy = String.valueOf(body.getOrDefault("decided_by", "demo"));
        return ResultVO.ok(identityService.decide(id, accept, target, decidedBy));
    }

    @GetMapping("/ledger")
    public ResultVO<List<Map<String, Object>>> ledger(@RequestParam Long objectTypeId) {
        return ResultVO.ok(identityService.ledger(objectTypeId));
    }

    /** 手工新增别名（运行时确认链路的台账代偿） */
    @PostMapping("/aliases")
    public ResultVO<EntityAlias> addAlias(@RequestBody Map<String, Object> body) {
        return ResultVO.ok(identityService.addAlias(
                Long.valueOf(String.valueOf(body.get("object_type_id"))),
                String.valueOf(body.get("ontology_id")),
                String.valueOf(body.get("alias_system")),
                String.valueOf(body.get("alias_value")),
                String.valueOf(body.getOrDefault("user", "demo"))));
    }

    @DeleteMapping("/aliases/{id}")
    public ResultVO<Void> removeAlias(@PathVariable Long id) {
        identityService.removeAlias(id);
        return ResultVO.ok();
    }

    @GetMapping("/stats")
    public ResultVO<List<Map<String, Object>>> stats() {
        return ResultVO.ok(identityService.stats());
    }
}
