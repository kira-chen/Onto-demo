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
 * 对象类型实现接口（实现关系，对象类型 × 接口）。
 */
@Getter
@Setter
@NoArgsConstructor
@Entity
@Table(name = "object_type_interface")
public class ObjectTypeInterface {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    private Long objectTypeId;

    private Long interfaceId;
}
