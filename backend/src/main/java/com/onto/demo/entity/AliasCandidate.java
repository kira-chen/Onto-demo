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

import java.math.BigDecimal;
import java.time.OffsetDateTime;
import java.util.Map;

@Getter
@Setter
@NoArgsConstructor
@Entity
@Table(name = "alias_candidate")
public class AliasCandidate {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    private Long objectTypeId;

    private String aliasSystem;

    private String aliasValue;

    /** 算法给出的候选归属；可为空=无候选，需人工处理 */
    private String candidateOntologyId;

    private BigDecimal score;

    /** {name_sim, tax_no_match, normalized...}，工作台高亮展示 */
    @JdbcTypeCode(SqlTypes.JSON)
    private Map<String, Object> evidence;

    /** 外部原始记录快照，供并排比对 */
    @JdbcTypeCode(SqlTypes.JSON)
    private Map<String, Object> rawRecord;

    /** PENDING / ACCEPTED / REJECTED */
    private String status = "PENDING";

    private String decidedBy;

    private OffsetDateTime decidedAt;

    private OffsetDateTime createdAt = OffsetDateTime.now();
}
