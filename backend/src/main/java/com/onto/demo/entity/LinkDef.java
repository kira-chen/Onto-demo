package com.onto.demo.entity;

import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;

import java.time.OffsetDateTime;
import java.util.Map;

@Getter
@Setter
@NoArgsConstructor
@Entity
@Table(name = "link_def")
public class LinkDef {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    private String apiName;

    private String displayName;

    private Long fromObjectTypeId;

    private Long toObjectTypeId;

    /** N:1 / 1:N */
    private String cardinality;

    /** {from_prop, via:"alias"|"direct", alias_system} */
    @JdbcTypeCode(SqlTypes.JSON)
    private Map<String, Object> joinRule;

    private OffsetDateTime createdAt = OffsetDateTime.now();
}
