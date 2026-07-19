package com.onto.demo.service;

import com.onto.demo.entity.PropertyDef;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;

class ValueNormalizerTest {

    private PropertyDef prop(String dataType, Map<String, Object> transformConfig) {
        PropertyDef p = new PropertyDef();
        p.setApiName("f");
        p.setDataType(dataType);
        p.setTransformConfig(transformConfig);
        return p;
    }

    // ---------- 数字 ----------

    @Test
    void intAcceptsCleanAndFormattedStrings() {
        assertEquals(20L, ValueNormalizer.normalize(prop("INT", null), 20).value());
        assertEquals(20L, ValueNormalizer.normalize(prop("INT", null), " 20 ").value());
        assertEquals(1234L, ValueNormalizer.normalize(prop("INT", null), "1,234").value());
        assertEquals(20L, ValueNormalizer.normalize(prop("INT", null), "２０").value()); // 全角
        assertEquals(20L, ValueNormalizer.normalize(prop("INT", null), 20.0).value());
    }

    @Test
    void intRejectsGarbageAndFractions() {
        assertNotNull(ValueNormalizer.normalize(prop("INT", null), "20台").error());
        assertNotNull(ValueNormalizer.normalize(prop("INT", null), "abc").error());
        assertNotNull(ValueNormalizer.normalize(prop("INT", null), 20.5).error());
        assertNotNull(ValueNormalizer.normalize(prop("INT", null), true).error());
    }

    @Test
    void unitStripAndScale() {
        Map<String, Object> cfg = Map.of("unit_strip", List.of("台", "件"));
        assertEquals(20L, ValueNormalizer.normalize(prop("INT", cfg), "20台").value());
        assertEquals(20L, ValueNormalizer.normalize(prop("INT", cfg), "20 件").value());

        Map<String, Object> wan = Map.of("unit_strip", List.of("万元"), "scale", 10000);
        assertEquals(1350000.0, ValueNormalizer.normalize(prop("MONEY", wan), "135万元").value());
    }

    @Test
    void unitScaleHandlesMixedUnitsInSameField() {
        // 同一字段里"135万元"和"¥1,200"（元）混用：剥到哪个单位按哪个换算
        Map<String, Object> cfg = Map.of("unit_scale", Map.of("万元", 10000, "元", 1));
        assertEquals(1350000.0, ValueNormalizer.normalize(prop("MONEY", cfg), "135万元").value());
        assertEquals(1200.0, ValueNormalizer.normalize(prop("MONEY", cfg), "¥1,200").value());
        assertEquals(1200.0, ValueNormalizer.normalize(prop("MONEY", cfg), "1200元").value());
        // 最长后缀优先：万元 优先于 元
        assertEquals(20000.0, ValueNormalizer.normalize(prop("MONEY", cfg), "2万元").value());
    }

    @Test
    void moneyStripsCurrencySymbols() {
        assertEquals(480000.0, ValueNormalizer.normalize(prop("MONEY", null), "¥480,000").value());
        assertEquals(99.5, ValueNormalizer.normalize(prop("DECIMAL", null), "99.5").value());
    }

    // ---------- 日期 ----------

    @Test
    void dateAcceptsCommonFormats() {
        assertEquals("2026-07-01", ValueNormalizer.normalize(prop("DATE", null), "2026-07-01").value());
        assertEquals("2026-07-01", ValueNormalizer.normalize(prop("DATE", null), "2026/7/1").value());
        assertEquals("2026-07-01", ValueNormalizer.normalize(prop("DATE", null), "20260701").value());
        assertEquals("2026-07-01", ValueNormalizer.normalize(prop("DATE", null), "2026年7月1日").value());
        assertEquals("2026-07-01 08:30:00",
                ValueNormalizer.normalize(prop("DATE", null), "2026-7-1 8:30").value());
        assertEquals("2026-07-16 07:50:00",
                ValueNormalizer.normalize(prop("DATE", null), "2026-07-16T07:50:00+08:00").value());
    }

    @Test
    void dateExplicitFormatWins() {
        Map<String, Object> cfg = Map.of("date_format", "dd-MM-yyyy");
        assertEquals("2026-07-01", ValueNormalizer.normalize(prop("DATE", cfg), "01-07-2026").value());
    }

    @Test
    void dateRejectsGarbage() {
        assertNotNull(ValueNormalizer.normalize(prop("DATE", null), "上周三").error());
        assertNotNull(ValueNormalizer.normalize(prop("DATE", null), 20260701).error());
    }

    // ---------- 布尔 ----------

    @Test
    void boolAcceptsManySpellings() {
        for (Object v : List.of(true, "true", "Y", "yes", "是", "1", 1)) {
            assertEquals(true, ValueNormalizer.normalize(prop("BOOL", null), v).value(), "v=" + v);
        }
        for (Object v : List.of(false, "false", "N", "no", "否", "0", 0)) {
            assertEquals(false, ValueNormalizer.normalize(prop("BOOL", null), v).value(), "v=" + v);
        }
        assertNotNull(ValueNormalizer.normalize(prop("BOOL", null), "maybe").error());
    }

    // ---------- 字符串与空值 ----------

    @Test
    void stringTrimsAndNullPasses() {
        assertEquals("华东精密", ValueNormalizer.normalize(prop("STRING", null), "  华东精密  ").value());
        assertNull(ValueNormalizer.normalize(prop("STRING", null), null).value());
        assertNull(ValueNormalizer.normalize(prop("INT", null), "  ").value());
    }

    @Test
    void enumKeepsRawCodeAsString() {
        assertEquals("35", ValueNormalizer.normalize(prop("ENUM", null), " 35 ").value());
        assertEquals("35", ValueNormalizer.normalize(prop("ENUM", null), 35).value());
    }
}
