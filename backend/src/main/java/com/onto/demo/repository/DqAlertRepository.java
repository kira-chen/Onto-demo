package com.onto.demo.repository;

import com.onto.demo.entity.DqAlert;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;
import java.util.Optional;

public interface DqAlertRepository extends JpaRepository<DqAlert, Long> {

    List<DqAlert> findByStatusOrderByCreatedAtDesc(String status);

    List<DqAlert> findAllByOrderByCreatedAtDesc();

    Optional<DqAlert> findByPropertyDefIdAndOntologyIdAndRawValueAndStatus(
            Long propertyDefId, String ontologyId, String rawValue, String status);

    List<DqAlert> findByPropertyDefIdAndStatus(Long propertyDefId, String status);

    long countByStatus(String status);
}
