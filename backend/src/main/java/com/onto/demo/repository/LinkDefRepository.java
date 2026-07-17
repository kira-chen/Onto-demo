package com.onto.demo.repository;

import com.onto.demo.entity.LinkDef;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;

public interface LinkDefRepository extends JpaRepository<LinkDef, Long> {

    List<LinkDef> findByFromObjectTypeId(Long fromObjectTypeId);

    List<LinkDef> findByToObjectTypeId(Long toObjectTypeId);
}
