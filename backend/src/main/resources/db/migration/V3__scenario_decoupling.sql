-- 功能与数据解耦：
-- 1. 对象类型增加展示属性配置（替代代码里写死的展示字段偏好）
ALTER TABLE object_type_def
    ADD COLUMN display_prop VARCHAR(64);
COMMENT ON COLUMN object_type_def.display_prop IS '对象展示名取哪个属性（场景包配置，不再硬编码）';

-- 2. 摘除 V2 预埋的示例场景源系统（源系统改由场景包导入注册）。
--    仅在完全未被引用时删除：已有建模数据的存量库为 no-op，全新库得到无场景数据的干净系统。
DELETE
FROM source_system s
WHERE s.code IN ('crm', 'erp', 'oms', 'wms')
  AND NOT EXISTS (SELECT 1 FROM property_def p WHERE p.source_system_id = s.id)
  AND NOT EXISTS (SELECT 1 FROM object_type_def t WHERE t.pk_source_system_id = s.id)
  AND NOT EXISTS (SELECT 1 FROM sync_task st WHERE st.source_system_id = s.id);
