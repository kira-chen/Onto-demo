package com.onto.demo.repository;

import com.onto.demo.entity.OntObject;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;
import java.util.Optional;

public interface OntObjectRepository extends JpaRepository<OntObject, Long> {

    Optional<OntObject> findByObjectTypeIdAndOntologyId(Long objectTypeId, String ontologyId);

    List<OntObject> findByObjectTypeIdOrderByOntologyId(Long objectTypeId);

    long countByObjectTypeId(Long objectTypeId);
}
