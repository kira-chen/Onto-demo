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

/**
 * 共享属性类型：可跨对象类型复用的属性定义。是 Interface 的构成件。
 */
@Getter
@Setter
@NoArgsConstructor
@Entity
@Table(name = "shared_property_type")
public class SharedPropertyType {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    private String apiName;

    private String displayName;

    private String dataType;

    /** 该共享属性的值类型约束（可空） */
    private Long valueTypeId;

    private String description;

    private OffsetDateTime createdAt = OffsetDateTime.now();

    private OffsetDateTime updatedAt = OffsetDateTime.now();
}
