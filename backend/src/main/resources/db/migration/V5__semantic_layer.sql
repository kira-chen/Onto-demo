-- 语义层完善：归户策略上移 + 属性级敏感标记
--
-- 背景：归户策略（靠什么把多个源系统里的记录认成同一个实体）是一条**本体事实**，
-- 属于对象类型自身的语义，而不是某一条同步任务的运行参数。V4 之前它声明在
-- sync_task.config.match 上，导致同一个对象类型接多个源系统时出现多份可能互相
-- 矛盾的声明，且没有任何单一权威处能回答「Customer 靠什么识别」。此处上移到
-- object_type_def，sync_task.config 只保留「这个源怎么读」（collection /
-- record_key_field / alias_fields）。

-- 1. 归户策略上移 ---------------------------------------------------------
ALTER TABLE object_type_def
    ADD COLUMN identity_config JSONB;
COMMENT ON COLUMN object_type_def.identity_config IS
    '归户策略（语义层事实）：{strong:[{prop,field}], fuzzy:{prop,field,threshold}}；'
    '读取时优先此列，为空则回落 sync_task.config.match（兼容存量场景包）';

-- 存量搬迁：同一对象类型有多条任务声明 match 时取 id 最小的一条为权威
UPDATE object_type_def t
SET identity_config = sub.match_cfg
FROM (SELECT DISTINCT ON (object_type_id) object_type_id, config -> 'match' AS match_cfg
      FROM sync_task
      WHERE config ? 'match'
      ORDER BY object_type_id, id) sub
WHERE t.id = sub.object_type_id
  AND t.identity_config IS NULL;

-- 2. 属性级敏感标记 -------------------------------------------------------
ALTER TABLE property_def
    ADD COLUMN sensitivity VARCHAR(16) NOT NULL DEFAULT 'PUBLIC';
COMMENT ON COLUMN property_def.sensitivity IS
    '敏感级：PUBLIC / INTERNAL / CONFIDENTIAL；查询链路按调用角色的许可级脱敏';
