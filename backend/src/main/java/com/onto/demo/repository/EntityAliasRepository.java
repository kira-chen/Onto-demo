package com.onto.demo.repository;

import com.onto.demo.entity.EntityAlias;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;
import java.util.Optional;

public interface EntityAliasRepository extends JpaRepository<EntityAlias, Long> {

    Optional<EntityAlias> findByObjectTypeIdAndAliasSystemAndAliasValue(Long objectTypeId, String aliasSystem, String aliasValue);

    List<EntityAlias> findByObjectTypeIdAndOntologyId(Long objectTypeId, String ontologyId);

    List<EntityAlias> findByObjectTypeId(Long objectTypeId);

    List<EntityAlias> findByAliasValue(String aliasValue);

    List<EntityAlias> findByAliasValueContaining(String q);

    long countByObjectTypeId(Long objectTypeId);
}
