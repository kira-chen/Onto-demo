package com.onto.demo.entity;

import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

import java.math.BigDecimal;
import java.time.OffsetDateTime;

@Getter
@Setter
@NoArgsConstructor
@Entity
@Table(name = "entity_alias")
public class EntityAlias {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    private Long objectTypeId;

    private String ontologyId;

    /** 来源命名空间：crm / erp / shortname / wechat_note ... */
    private String aliasSystem;

    private String aliasValue;

    private BigDecimal confidence = BigDecimal.ONE;

    /** AUTO:tax_no / FDE:张伟 / USER:销售-李莉 */
    private String confirmedBy;

    private OffsetDateTime createdAt = OffsetDateTime.now();
}
