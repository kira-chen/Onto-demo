-- 预注册四个内嵌 mock 源系统（设计文档 §0：mock 源内嵌 demo 后端）
INSERT INTO source_system (code, name, base_url, status)
VALUES ('crm', '销售易CRM', '/mock/crm', 'ACTIVE'),
       ('erp', '用友ERP', '/mock/erp', 'ACTIVE'),
       ('oms', '订单中心OMS', '/mock/oms', 'ACTIVE'),
       ('wms', '仓储WMS', '/mock/wms', 'ACTIVE');
