package com.onto.demo.repository;

import com.onto.demo.entity.SyncTask;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;
import java.util.Optional;

public interface SyncTaskRepository extends JpaRepository<SyncTask, Long> {

    Optional<SyncTask> findByObjectTypeIdAndSourceSystemId(Long objectTypeId, Long sourceSystemId);

    List<SyncTask> findByEnabledTrue();

    long countBySourceSystemId(Long sourceSystemId);
}
