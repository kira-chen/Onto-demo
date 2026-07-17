package com.onto.demo.repository;

import com.onto.demo.entity.SyncRun;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;

public interface SyncRunRepository extends JpaRepository<SyncRun, Long> {

    List<SyncRun> findTop20ByTaskIdOrderByStartedAtDesc(Long taskId);

    List<SyncRun> findTop50ByOrderByStartedAtDesc();
}
