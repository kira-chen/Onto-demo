-- 语义层结构收敛：补齐公开概念模型里的三个可复用/多态语义件。
--
-- 本次只立「结构 + 关联关系 + 发布校验」，丰富行为（数据级强约束、复用重构工具、多态集合代数）
-- 留空待未来扩展。对齐 Palantir Ontology 的语义元素：Value Type / Shared Property Type / Interface。

-- 1. Value Type：给基础类型套命名约束（可复用）------------------------------
--    如「统一社会信用代码」= STRING + 18 位正则。属性的类型可指向一个 Value Type。
CREATE TABLE value_type (
    id                BIGSERIAL PRIMARY KEY,
    api_name          VARCHAR(64)  NOT NULL UNIQUE,
    display_name      VARCHAR(128) NOT NULL,
    base_type         VARCHAR(16)  NOT NULL,  -- STRING/INT/DECIMAL/MONEY/DATE/BOOL/ENUM
    constraint_config JSONB,                  -- {regex, min, max, length, enum:[...]}；本轮仅存结构不强校验数据
    description       TEXT,
    created_at        TIMESTAMPTZ  NOT NULL DEFAULT now(),
    updated_at        TIMESTAMPTZ  NOT NULL DEFAULT now()
);
COMMENT ON TABLE value_type IS '值类型：基础类型 + 命名语义约束（可复用）';

-- 2. Shared Property Type：可跨对象类型复用的属性定义 ------------------------
--    如「统一社会信用代码」定义一次，Customer / Supplier 都引用，口径一致。
CREATE TABLE shared_property_type (
    id            BIGSERIAL PRIMARY KEY,
    api_name      VARCHAR(64)  NOT NULL UNIQUE,
    display_name  VARCHAR(128) NOT NULL,
    data_type     VARCHAR(16)  NOT NULL,
    value_type_id BIGINT REFERENCES value_type (id) ON DELETE SET NULL,
    description   TEXT,
    created_at    TIMESTAMPTZ  NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ  NOT NULL DEFAULT now()
);
COMMENT ON TABLE shared_property_type IS '共享属性类型：可复用的属性定义（Interface 的构成件）';

-- 3. Interface：一组共享属性的集合，对象类型可「实现」它（本体级多态）--------
CREATE TABLE interface_type (
    id           BIGSERIAL PRIMARY KEY,
    api_name     VARCHAR(64)  NOT NULL UNIQUE,
    display_name VARCHAR(128) NOT NULL,
    description  TEXT,
    created_at   TIMESTAMPTZ  NOT NULL DEFAULT now(),
    updated_at   TIMESTAMPTZ  NOT NULL DEFAULT now()
);
COMMENT ON TABLE interface_type IS '接口类型：一组共享属性，对象类型实现它以获得多态可检索性';

-- 3a. 接口声明的属性集（interface —— shared_property_type 多对多）
CREATE TABLE interface_property (
    id                     BIGSERIAL PRIMARY KEY,
    interface_id           BIGINT  NOT NULL REFERENCES interface_type (id) ON DELETE CASCADE,
    shared_property_type_id BIGINT NOT NULL REFERENCES shared_property_type (id) ON DELETE CASCADE,
    required               BOOLEAN NOT NULL DEFAULT TRUE,
    UNIQUE (interface_id, shared_property_type_id)
);
COMMENT ON TABLE interface_property IS '接口声明的属性（接口 × 共享属性类型）';

-- 3b. 对象类型实现接口（object_type —— interface 多对多）
CREATE TABLE object_type_interface (
    id             BIGSERIAL PRIMARY KEY,
    object_type_id BIGINT NOT NULL REFERENCES object_type_def (id) ON DELETE CASCADE,
    interface_id   BIGINT NOT NULL REFERENCES interface_type (id) ON DELETE CASCADE,
    UNIQUE (object_type_id, interface_id)
);
COMMENT ON TABLE object_type_interface IS '对象类型实现的接口（实现关系）';

-- 4. property_def 关联到共享属性类型 / 值类型（都可空：本地属性不引用即可）----
ALTER TABLE property_def
    ADD COLUMN shared_property_type_id BIGINT REFERENCES shared_property_type (id) ON DELETE SET NULL,
    ADD COLUMN value_type_id           BIGINT REFERENCES value_type (id) ON DELETE SET NULL;
COMMENT ON COLUMN property_def.shared_property_type_id IS '本属性基于哪个共享属性类型（可空=本地私有属性）';
COMMENT ON COLUMN property_def.value_type_id IS '本属性的值类型约束（可空）；也可由共享属性类型间接带来';
