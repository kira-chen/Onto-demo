package com.onto.demo.entity;

import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

/**
 * 接口声明的属性（接口 × 共享属性类型）。
 */
@Getter
@Setter
@NoArgsConstructor
@Entity
@Table(name = "interface_property")
public class InterfaceProperty {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    private Long interfaceId;

    private Long sharedPropertyTypeId;

    private Boolean required = true;
}
