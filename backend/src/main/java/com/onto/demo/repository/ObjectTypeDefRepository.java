package com.onto.demo.repository;

import com.onto.demo.entity.ObjectTypeDef;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.Optional;

public interface ObjectTypeDefRepository extends JpaRepository<ObjectTypeDef, Long> {

    Optional<ObjectTypeDef> findByApiName(String apiName);

    long countByPkSourceSystemId(Long sourceSystemId);
}
