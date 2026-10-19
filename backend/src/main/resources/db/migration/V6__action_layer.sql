-- 动力层起步：本体不只是「看板」，也是「控制面板」。
--
-- 语义层回答「世界是什么」，动力层回答「能对世界做什么」。所有对本体对象的变更都收敛到
-- 动作类型（Action Type）这一个入口——于是校验、审计、（未来的）模拟与 AI 调用都有统一抓手。
-- 这与 Palantir Ontology 的 Action Type + ontology edits 是同一思路。

-- 1. 动作类型定义（元数据，语义层之上的一等公民）----------------------------
CREATE TABLE action_type_def (
    id             BIGSERIAL PRIMARY KEY,
    api_name       VARCHAR(64)  NOT NULL UNIQUE,
    display_name   VARCHAR(128) NOT NULL,
    object_type_id BIGINT       NOT NULL REFERENCES object_type_def (id) ON DELETE CASCADE,
    description    TEXT,
    params         JSONB,                 -- 入参定义 [{name, label, data_type, required}]
    rules          JSONB,                 -- 前置校验 [{left, op, right, message}]，left/right 取 param:/prop:/字面量
    effect         JSONB        NOT NULL, -- 副作用 {type:"SET_PROPERTY", assignments:[{prop, from_param}], writeback:bool}
    status         VARCHAR(16)  NOT NULL DEFAULT 'ACTIVE',
    created_at     TIMESTAMPTZ  NOT NULL DEFAULT now(),
    updated_at     TIMESTAMPTZ  NOT NULL DEFAULT now()
);
COMMENT ON TABLE action_type_def IS '动作类型定义（动力层：对本体对象的可执行业务动作）';

-- 2. 本体编辑审计（每次动作执行的不可变记录）--------------------------------
CREATE TABLE ontology_edit (
    id              BIGSERIAL PRIMARY KEY,
    action_type_id  BIGINT REFERENCES action_type_def (id) ON DELETE SET NULL,
    action_api_name VARCHAR(64)  NOT NULL, -- 冗余留痕：动作定义被删也能追溯执行历史
    object_type_id  BIGINT       NOT NULL,
    ontology_id     VARCHAR(64)  NOT NULL,
    params          JSONB,                 -- 本次入参
    before          JSONB,                 -- 受影响属性的改动前快照
    after           JSONB,                 -- 改动后
    writeback       JSONB,                 -- 回写源系统的结果 {attempted, ok, detail}
    performed_by    VARCHAR(64),
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT now()
);
COMMENT ON TABLE ontology_edit IS '本体编辑审计：动作执行的不可变留痕（前后快照 + 回写结果）';
CREATE INDEX idx_edit_object ON ontology_edit (object_type_id, ontology_id, created_at DESC);
