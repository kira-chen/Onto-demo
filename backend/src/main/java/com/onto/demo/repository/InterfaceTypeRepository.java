package com.onto.demo.repository;

import com.onto.demo.entity.InterfaceType;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.Optional;

public interface InterfaceTypeRepository extends JpaRepository<InterfaceType, Long> {

    Optional<InterfaceType> findByApiName(String apiName);
}
