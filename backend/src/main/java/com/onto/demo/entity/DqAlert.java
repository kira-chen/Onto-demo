package com.onto.demo.entity;

import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

import java.time.OffsetDateTime;

@Getter
@Setter
@NoArgsConstructor
@Entity
@Table(name = "dq_alert")
public class DqAlert {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    private Long propertyDefId;

    private String ontologyId;

    private String rawValue;

    /** UNKNOWN_ENUM / TYPE_ERROR / REQUIRED_MISSING */
    private String rule;

    /** OPEN / RESOLVED */
    private String status = "OPEN";

    private OffsetDateTime createdAt = OffsetDateTime.now();

    private OffsetDateTime resolvedAt;
}
