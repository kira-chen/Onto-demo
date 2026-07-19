package com.onto.demo.repository;

import com.onto.demo.entity.PropertyDef;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;
import java.util.Optional;

public interface PropertyDefRepository extends JpaRepository<PropertyDef, Long> {

    List<PropertyDef> findByObjectTypeIdOrderBySortOrderAscIdAsc(Long objectTypeId);

    Optional<PropertyDef> findByObjectTypeIdAndApiName(Long objectTypeId, String apiName);

    long countBySourceSystemId(Long sourceSystemId);
}
