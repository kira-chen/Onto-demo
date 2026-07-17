-- 本体数据层管理 Demo：四组 11 张表（设计文档 §1）
-- A. 元数据组 ------------------------------------------------------------

CREATE TABLE source_system (
    id            BIGSERIAL PRIMARY KEY,
    code          VARCHAR(64)  NOT NULL UNIQUE,
    name          VARCHAR(128) NOT NULL,
    base_url      VARCHAR(256) NOT NULL,
    status        VARCHAR(16)  NOT NULL DEFAULT 'ACTIVE',
    last_probe_at TIMESTAMPTZ,
    probe_ok      BOOLEAN,
    created_at    TIMESTAMPTZ  NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ  NOT NULL DEFAULT now()
);
COMMENT ON TABLE source_system IS '源系统注册';

CREATE TABLE object_type_def (
    id                  BIGSERIAL PRIMARY KEY,
    api_name            VARCHAR(64)  NOT NULL UNIQUE,
    display_name        VARCHAR(128) NOT NULL,
    pk_strategy         VARCHAR(16)  NOT NULL, -- BORROW / MINT
    pk_source_system_id BIGINT REFERENCES source_system (id),
    pk_source_field     VARCHAR(128),
    pk_prefix           VARCHAR(16),
    description         TEXT,
    status              VARCHAR(16)  NOT NULL DEFAULT 'DRAFT', -- DRAFT / ACTIVE
    created_at          TIMESTAMPTZ  NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ  NOT NULL DEFAULT now()
);
COMMENT ON TABLE object_type_def IS '对象类型定义';

CREATE TABLE property_def (
    id                      BIGSERIAL PRIMARY KEY,
    object_type_id          BIGINT       NOT NULL REFERENCES object_type_def (id) ON DELETE CASCADE,
    api_name                VARCHAR(64)  NOT NULL,
    display_name            VARCHAR(128) NOT NULL,
    data_type               VARCHAR(16)  NOT NULL, -- STRING/INT/DECIMAL/MONEY/DATE/BOOL/ENUM
    mode                    VARCHAR(16)  NOT NULL, -- MATERIALIZED / VIRTUAL / DERIVED
    source_system_id        BIGINT REFERENCES source_system (id),
    source_field            VARCHAR(128),
    resolver_config         JSONB,
    derive_formula          TEXT,
    transform_config        JSONB,
    freshness_sla_s         INT,
    force_refresh_on_action BOOLEAN      NOT NULL DEFAULT FALSE,
    write_class             VARCHAR(128), -- 动作层扩展位，demo 不用
    is_required             BOOLEAN      NOT NULL DEFAULT FALSE,
    sort_order              INT          NOT NULL DEFAULT 0,
    created_at              TIMESTAMPTZ  NOT NULL DEFAULT now(),
    updated_at              TIMESTAMPTZ  NOT NULL DEFAULT now(),
    UNIQUE (object_type_id, api_name)
);
COMMENT ON TABLE property_def IS '属性定义（数据层核心资产表）';

CREATE TABLE link_def (
    id                  BIGSERIAL PRIMARY KEY,
    api_name            VARCHAR(64)  NOT NULL,
    display_name        VARCHAR(128) NOT NULL,
    from_object_type_id BIGINT       NOT NULL REFERENCES object_type_def (id) ON DELETE CASCADE,
    to_object_type_id   BIGINT       NOT NULL REFERENCES object_type_def (id) ON DELETE CASCADE,
    cardinality         VARCHAR(8)   NOT NULL, -- N:1 / 1:N
    join_rule           JSONB        NOT NULL,
    created_at          TIMESTAMPTZ  NOT NULL DEFAULT now(),
    UNIQUE (from_object_type_id, api_name)
);
COMMENT ON TABLE link_def IS '关系定义';

-- B. 身份组 --------------------------------------------------------------

CREATE TABLE entity_alias (
    id             BIGSERIAL PRIMARY KEY,
    object_type_id BIGINT        NOT NULL REFERENCES object_type_def (id) ON DELETE CASCADE,
    ontology_id    VARCHAR(128)  NOT NULL,
    alias_system   VARCHAR(64)   NOT NULL,
    alias_value    VARCHAR(256)  NOT NULL,
    confidence     NUMERIC(3, 2) NOT NULL DEFAULT 1.0,
    confirmed_by   VARCHAR(128)  NOT NULL,
    created_at     TIMESTAMPTZ   NOT NULL DEFAULT now(),
    UNIQUE (object_type_id, alias_system, alias_value)
);
COMMENT ON TABLE entity_alias IS '别名映射（户口本）';
CREATE INDEX idx_alias_ontology ON entity_alias (object_type_id, ontology_id);

CREATE TABLE alias_candidate (
    id                    BIGSERIAL PRIMARY KEY,
    object_type_id        BIGINT       NOT NULL REFERENCES object_type_def (id) ON DELETE CASCADE,
    alias_system          VARCHAR(64)  NOT NULL,
    alias_value           VARCHAR(256) NOT NULL,
    candidate_ontology_id VARCHAR(128),
    score                 NUMERIC(3, 2),
    evidence              JSONB,
    raw_record            JSONB,
    status                VARCHAR(16)  NOT NULL DEFAULT 'PENDING', -- PENDING/ACCEPTED/REJECTED
    decided_by            VARCHAR(128),
    decided_at            TIMESTAMPTZ,
    created_at            TIMESTAMPTZ  NOT NULL DEFAULT now()
);
COMMENT ON TABLE alias_candidate IS '身份归户待确认队列';

-- C. 对象组 --------------------------------------------------------------

CREATE TABLE ont_object (
    id             BIGSERIAL PRIMARY KEY,
    object_type_id BIGINT       NOT NULL REFERENCES object_type_def (id) ON DELETE CASCADE,
    ontology_id    VARCHAR(128) NOT NULL,
    props          JSONB        NOT NULL DEFAULT '{}', -- 只含物化+派生落库属性
    synced_at      TIMESTAMPTZ,
    created_at     TIMESTAMPTZ  NOT NULL DEFAULT now(),
    UNIQUE (object_type_id, ontology_id)
);
COMMENT ON TABLE ont_object IS '物化对象通用存储（demo 简化：单表 JSONB；生产形态应按类型分表）';

-- D. 运行组 --------------------------------------------------------------

CREATE TABLE sync_task (
    id               BIGSERIAL PRIMARY KEY,
    object_type_id   BIGINT      NOT NULL REFERENCES object_type_def (id) ON DELETE CASCADE,
    source_system_id BIGINT      NOT NULL REFERENCES source_system (id),
    cron_expr        VARCHAR(64),
    config           JSONB, -- {collection, record_key_field, alias_fields, match:{strong,fuzzy}}
    last_watermark   TIMESTAMPTZ,
    enabled          BOOLEAN     NOT NULL DEFAULT TRUE,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (object_type_id, source_system_id)
);
COMMENT ON TABLE sync_task IS '同步任务';

CREATE TABLE sync_run (
    id          BIGSERIAL PRIMARY KEY,
    task_id     BIGINT      NOT NULL REFERENCES sync_task (id) ON DELETE CASCADE,
    started_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    finished_at TIMESTAMPTZ,
    status      VARCHAR(16) NOT NULL DEFAULT 'RUNNING', -- RUNNING/SUCCESS/FAILED
    stats       JSONB, -- {fetched,matched,upserted,unmatched_to_candidates,dq_alerts}
    error_msg   TEXT
);
COMMENT ON TABLE sync_run IS '同步运行历史';

CREATE TABLE dq_alert (
    id              BIGSERIAL PRIMARY KEY,
    property_def_id BIGINT       NOT NULL REFERENCES property_def (id) ON DELETE CASCADE,
    ontology_id     VARCHAR(128) NOT NULL,
    raw_value       TEXT,
    rule            VARCHAR(32)  NOT NULL, -- UNKNOWN_ENUM/TYPE_ERROR/REQUIRED_MISSING
    status          VARCHAR(16)  NOT NULL DEFAULT 'OPEN', -- OPEN/RESOLVED
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT now(),
    resolved_at     TIMESTAMPTZ
);
COMMENT ON TABLE dq_alert IS '数据质量告警';

CREATE TABLE virtual_fetch_log (
    id              BIGSERIAL PRIMARY KEY,
    property_def_id BIGINT       NOT NULL REFERENCES property_def (id) ON DELETE CASCADE,
    ontology_id     VARCHAR(128) NOT NULL,
    latency_ms      INT,
    cache_hit       BOOLEAN,
    success         BOOLEAN,
    fetched_at      TIMESTAMPTZ  NOT NULL DEFAULT now()
);
COMMENT ON TABLE virtual_fetch_log IS '虚拟属性穿透日志（观测用）';
