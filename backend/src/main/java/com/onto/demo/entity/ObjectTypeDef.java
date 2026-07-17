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

    /** DRAFT / ACTIVE */
    private String status = "DRAFT";

    private OffsetDateTime createdAt = OffsetDateTime.now();

    private OffsetDateTime updatedAt = OffsetDateTime.now();
}
