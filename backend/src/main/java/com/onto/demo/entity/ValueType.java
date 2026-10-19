package com.onto.demo.entity;

import jakarta.persistence.Column;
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

/**
 * 值类型：基础类型 + 命名语义约束（如「统一社会信用代码」= STRING + 18 位正则）。
 * 本轮只立结构，约束不对数据强校验（丰富行为待未来扩展）。
 */
@Getter
@Setter
@NoArgsConstructor
@Entity
@Table(name = "value_type")
public class ValueType {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    private String apiName;

    private String displayName;

    /** STRING/INT/DECIMAL/MONEY/DATE/BOOL/ENUM */
    private String baseType;

    /** {regex, min, max, length, enum:[...]}；本轮仅存结构 */
    @Column(name = "constraint_config")
    @JdbcTypeCode(SqlTypes.JSON)
    private Map<String, Object> constraintConfig;

    private String description;

    private OffsetDateTime createdAt = OffsetDateTime.now();

    private OffsetDateTime updatedAt = OffsetDateTime.now();
}
