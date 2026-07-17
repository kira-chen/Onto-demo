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
@Table(name = "sync_run")
public class SyncRun {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    private Long taskId;

    private OffsetDateTime startedAt = OffsetDateTime.now();

    private OffsetDateTime finishedAt;

    /** RUNNING / SUCCESS / FAILED */
    private String status = "RUNNING";

    /** {fetched, matched, upserted, unmatched_to_candidates, dq_alerts} */
    @JdbcTypeCode(SqlTypes.JSON)
    private Map<String, Object> stats;

    private String errorMsg;
}
