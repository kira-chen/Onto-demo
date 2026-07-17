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
import java.util.HashMap;
import java.util.Map;

@Getter
@Setter
@NoArgsConstructor
@Entity
@Table(name = "ont_object")
public class OntObject {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    private Long objectTypeId;

    private String ontologyId;

    /** 只含物化+派生落库属性（存源系统原始值，读取时做码表/格式转换）；虚拟属性永不落这里 */
    @JdbcTypeCode(SqlTypes.JSON)
    private Map<String, Object> props = new HashMap<>();

    private OffsetDateTime syncedAt;

    private OffsetDateTime createdAt = OffsetDateTime.now();
}
