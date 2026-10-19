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

/**
 * 本体编辑审计：一次动作执行的不可变留痕。所有对本体对象的变更都经动作层产生一条此记录。
 */
@Getter
@Setter
@NoArgsConstructor
@Entity
@Table(name = "ontology_edit")
public class OntologyEdit {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    private Long actionTypeId;

    private String actionApiName;

    private Long objectTypeId;

    private String ontologyId;

    @JdbcTypeCode(SqlTypes.JSON)
    private Map<String, Object> params;

    /** 受影响属性的改动前快照 */
    @JdbcTypeCode(SqlTypes.JSON)
    private Map<String, Object> before;

    /** 改动后 */
    @JdbcTypeCode(SqlTypes.JSON)
    private Map<String, Object> after;

    /** 回写源系统结果 {attempted, ok, detail} */
    @JdbcTypeCode(SqlTypes.JSON)
    private Map<String, Object> writeback;

    private String performedBy;

    private OffsetDateTime createdAt = OffsetDateTime.now();
}
