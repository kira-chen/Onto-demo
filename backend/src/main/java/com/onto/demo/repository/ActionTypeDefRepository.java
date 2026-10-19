package com.onto.demo.repository;

import com.onto.demo.entity.ActionTypeDef;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;
import java.util.Optional;

public interface ActionTypeDefRepository extends JpaRepository<ActionTypeDef, Long> {

    Optional<ActionTypeDef> findByApiName(String apiName);

    List<ActionTypeDef> findByObjectTypeIdOrderByIdAsc(Long objectTypeId);
}
