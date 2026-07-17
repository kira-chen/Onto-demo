package com.onto.demo.repository;

import com.onto.demo.entity.AliasCandidate;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;
import java.util.Optional;

public interface AliasCandidateRepository extends JpaRepository<AliasCandidate, Long> {

    List<AliasCandidate> findByStatusOrderByScoreDesc(String status);

    Optional<AliasCandidate> findByObjectTypeIdAndAliasSystemAndAliasValueAndStatus(
            Long objectTypeId, String aliasSystem, String aliasValue, String status);

    long countByStatus(String status);

    long countByObjectTypeIdAndStatus(Long objectTypeId, String status);
}
