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

@Getter
@Setter
@NoArgsConstructor
@Entity
@Table(name = "model_draft")
public class ModelDraft {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    private String name;

    /** EDITING / PUBLISHED */
    private String status = "EDITING";

    /** 原始材料：{business_desc, systems:[{code,name,collections:[{name,key_field,records}]}]} */
    @JdbcTypeCode(SqlTypes.JSON)
    private Map<String, Object> materials;

    /** 模型草稿（场景包结构，集合不含 records） */
    @JdbcTypeCode(SqlTypes.JSON)
    private Map<String, Object> draft;

    /** AI 假设清单 */
    @JdbcTypeCode(SqlTypes.JSON)
    private List<String> assumptions;

    /** 埋点：{provider, model, latency_ms, usage, degraded} */
    @JdbcTypeCode(SqlTypes.JSON)
    private Map<String, Object> generationMeta;

    private OffsetDateTime createdAt = OffsetDateTime.now();

    private OffsetDateTime updatedAt = OffsetDateTime.now();
}
