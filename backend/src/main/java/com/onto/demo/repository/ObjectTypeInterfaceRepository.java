package com.onto.demo.repository;

import com.onto.demo.entity.ObjectTypeInterface;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;

public interface ObjectTypeInterfaceRepository extends JpaRepository<ObjectTypeInterface, Long> {

    List<ObjectTypeInterface> findByObjectTypeId(Long objectTypeId);

    List<ObjectTypeInterface> findByInterfaceId(Long interfaceId);
}
