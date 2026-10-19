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
@Table(name = "property_def")
public class PropertyDef {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    private Long objectTypeId;

    private String apiName;

    private String displayName;

    /** STRING/INT/DECIMAL/MONEY/DATE/BOOL/ENUM */
    private String dataType;

    /** MATERIALIZED / VIRTUAL / DERIVED */
    private String mode;

    private Long sourceSystemId;

    private String sourceField;

    /** 虚拟属性：{call, params, extract, cache_ttl_s, on_error} */
    @JdbcTypeCode(SqlTypes.JSON)
    private Map<String, Object> resolverConfig;

    /** 派生属性：受限表达式，如 qty * unit_price */
    private String deriveFormula;

    /** 码表映射/单位换算：{code_map:{...}, unknown_policy:"ALERT"|"PASS"} */
    @JdbcTypeCode(SqlTypes.JSON)
    private Map<String, Object> transformConfig;

    @jakarta.persistence.Column(name = "freshness_sla_s")
    private Integer freshnessSlaS;

    private Boolean forceRefreshOnAction = false;

    /** 动作层扩展位，demo 不用 */
    private String writeClass;

    /** PUBLIC / INTERNAL / CONFIDENTIAL：查询链路按调用角色的许可级脱敏 */
    private String sensitivity = "PUBLIC";

    /** 本属性基于哪个共享属性类型（可空=本地私有属性） */
    private Long sharedPropertyTypeId;

    /** 本属性的值类型约束（可空；也可由共享属性类型间接带来） */
    private Long valueTypeId;

    private Boolean isRequired = false;

    private Integer sortOrder = 0;

    private OffsetDateTime createdAt = OffsetDateTime.now();

    private OffsetDateTime updatedAt = OffsetDateTime.now();
}
