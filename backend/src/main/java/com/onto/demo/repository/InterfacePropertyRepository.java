package com.onto.demo.repository;

import com.onto.demo.entity.InterfaceProperty;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;

public interface InterfacePropertyRepository extends JpaRepository<InterfaceProperty, Long> {

    List<InterfaceProperty> findByInterfaceId(Long interfaceId);
}
