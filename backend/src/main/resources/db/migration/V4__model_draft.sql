-- AI 建模工作区：模型草稿（独立模块，后续可按用户角色单独开放）
CREATE TABLE model_draft (
    id              BIGSERIAL PRIMARY KEY,
    name            VARCHAR(128) NOT NULL,
    status          VARCHAR(16)  NOT NULL DEFAULT 'EDITING', -- EDITING / PUBLISHED
    materials       JSONB, -- 原始材料：{business_desc, systems:[{code,name,collections:[{name,key_field,records}]}]}
    draft           JSONB, -- 模型草稿：场景包结构（集合不含 records，发布时由 materials 注入）
    assumptions     JSONB, -- AI 的假设清单，供人工复核
    generation_meta JSONB, -- 可观测埋点：{provider, model, latency_ms, usage, degraded}
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ  NOT NULL DEFAULT now()
);
COMMENT ON TABLE model_draft IS 'AI 建模草稿（生成→人工修改→一键发布为业务对象）';
