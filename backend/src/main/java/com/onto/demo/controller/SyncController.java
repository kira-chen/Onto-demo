package com.onto.demo.controller;

import com.onto.demo.common.ResultVO;
import com.onto.demo.entity.SyncRun;
import com.onto.demo.entity.SyncTask;
import com.onto.demo.entity.VirtualFetchLog;
import com.onto.demo.repository.VirtualFetchLogRepository;
import com.onto.demo.service.SyncService;
import lombok.RequiredArgsConstructor;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.Map;

/**
 * 同步与质量监控接口。
 */
@RestController
@RequestMapping("/api")
@RequiredArgsConstructor
public class SyncController {

    private final SyncService syncService;
    private final VirtualFetchLogRepository fetchLogRepository;

    @GetMapping("/sync-tasks")
    public ResultVO<List<Map<String, Object>>> listTasks() {
        return ResultVO.ok(syncService.listTasks());
    }

    @PostMapping("/sync-tasks")
    public ResultVO<SyncTask> createTask(@RequestBody SyncTask body) {
        return ResultVO.ok(syncService.createTask(body));
    }

    @PutMapping("/sync-tasks/{id}")
    public ResultVO<SyncTask> updateTask(@PathVariable Long id, @RequestBody SyncTask body) {
        return ResultVO.ok(syncService.updateTask(id, body));
    }

    /** 立即同步 */
    @PostMapping("/sync-tasks/{id}/run")
    public ResultVO<SyncRun> run(@PathVariable Long id) {
        return ResultVO.ok(syncService.runTask(id));
    }

    @GetMapping("/sync-runs")
    public ResultVO<List<SyncRun>> runs(@RequestParam(required = false) Long taskId) {
        return ResultVO.ok(syncService.listRuns(taskId));
    }

    /** 穿透日志（对象浏览器「x秒前实时」徽章的数据来源） */
    @GetMapping("/virtual-fetch-logs")
    public ResultVO<List<VirtualFetchLog>> fetchLogs() {
        return ResultVO.ok(fetchLogRepository.findTop50ByOrderByFetchedAtDesc());
    }
}
