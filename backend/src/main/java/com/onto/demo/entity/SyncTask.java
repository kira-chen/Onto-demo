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
@Table(name = "sync_task")
public class SyncTask {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    private Long objectTypeId;

    private Long sourceSystemId;

    private String cronExpr;

    /** {collection, record_key_field, alias_fields:[{field,alias_system}], match:{strong:[{prop,field}], fuzzy:{prop,field,threshold}}} */
    @JdbcTypeCode(SqlTypes.JSON)
    private Map<String, Object> config;

    private OffsetDateTime lastWatermark;

    private Boolean enabled = true;

    private OffsetDateTime createdAt = OffsetDateTime.now();
}
