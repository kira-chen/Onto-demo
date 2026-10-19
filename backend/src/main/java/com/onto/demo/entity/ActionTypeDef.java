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
import java.util.List;
import java.util.Map;

/**
 * 动作类型：定义一个可对本体对象执行的业务动作（参数 + 校验 + 副作用）。
 */
@Getter
@Setter
@NoArgsConstructor
@Entity
@Table(name = "action_type_def")
public class ActionTypeDef {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    private String apiName;

    private String displayName;

    private Long objectTypeId;

    private String description;

    /** 入参定义 [{name, label, data_type, required}] */
    @JdbcTypeCode(SqlTypes.JSON)
    private List<Map<String, Object>> params;

    /** 前置校验 [{left, op, right, message}]，left/right 取 "param:xxx" / "prop:xxx" / 字面量 */
    @JdbcTypeCode(SqlTypes.JSON)
    private List<Map<String, Object>> rules;

    /** 副作用 {type:"SET_PROPERTY", assignments:[{prop, from_param}], writeback:bool} */
    @JdbcTypeCode(SqlTypes.JSON)
    private Map<String, Object> effect;

    /** ACTIVE / DISABLED */
    private String status = "ACTIVE";

    private OffsetDateTime createdAt = OffsetDateTime.now();

    private OffsetDateTime updatedAt = OffsetDateTime.now();
}
