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
@Table(name = "object_type_def")
public class ObjectTypeDef {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    private String apiName;

    private String displayName;

    /** BORROW（借用权威源ID）/ MINT（平台自铸） */
    private String pkStrategy;

    private Long pkSourceSystemId;

    private String pkSourceField;

    private String pkPrefix;

    /** 对象展示名取哪个属性（场景包配置，不硬编码） */
    private String displayProp;

    private String description;

    /**
     * 归户策略（语义层事实）：{strong:[{prop,field}], fuzzy:{prop,field,threshold}}。
     * 「靠什么把多个源的记录认成同一个实体」属于对象类型自身的语义，不是某条同步任务的运行参数。
     */
    @JdbcTypeCode(SqlTypes.JSON)
    private Map<String, Object> identityConfig;

    /** DRAFT / ACTIVE */
    private String status = "DRAFT";

    private OffsetDateTime createdAt = OffsetDateTime.now();

    private OffsetDateTime updatedAt = OffsetDateTime.now();
}
