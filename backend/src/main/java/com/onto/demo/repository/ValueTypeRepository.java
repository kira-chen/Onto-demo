package com.onto.demo.repository;

import com.onto.demo.entity.ValueType;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.Optional;

public interface ValueTypeRepository extends JpaRepository<ValueType, Long> {

    Optional<ValueType> findByApiName(String apiName);
}
