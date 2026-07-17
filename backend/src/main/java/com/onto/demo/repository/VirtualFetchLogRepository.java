package com.onto.demo.repository;

import com.onto.demo.entity.VirtualFetchLog;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;

public interface VirtualFetchLogRepository extends JpaRepository<VirtualFetchLog, Long> {

    List<VirtualFetchLog> findTop50ByOrderByFetchedAtDesc();
}
