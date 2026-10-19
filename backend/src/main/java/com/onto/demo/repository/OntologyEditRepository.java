package com.onto.demo.repository;

import com.onto.demo.entity.OntologyEdit;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;

public interface OntologyEditRepository extends JpaRepository<OntologyEdit, Long> {

    List<OntologyEdit> findByObjectTypeIdAndOntologyIdOrderByCreatedAtDesc(Long objectTypeId, String ontologyId);

    List<OntologyEdit> findTop50ByOrderByCreatedAtDesc();
}
