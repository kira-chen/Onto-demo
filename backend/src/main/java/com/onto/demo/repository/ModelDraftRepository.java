package com.onto.demo.repository;

import com.onto.demo.entity.ModelDraft;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;

public interface ModelDraftRepository extends JpaRepository<ModelDraft, Long> {

    List<ModelDraft> findAllByOrderByUpdatedAtDesc();
}
