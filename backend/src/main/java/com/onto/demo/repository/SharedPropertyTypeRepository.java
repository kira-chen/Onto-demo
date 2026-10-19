package com.onto.demo.repository;

import com.onto.demo.entity.SharedPropertyType;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.Optional;

public interface SharedPropertyTypeRepository extends JpaRepository<SharedPropertyType, Long> {

    Optional<SharedPropertyType> findByApiName(String apiName);
}
