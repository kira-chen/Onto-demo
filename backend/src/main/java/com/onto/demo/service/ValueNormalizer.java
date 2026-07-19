package com.onto.demo.service;

import com.onto.demo.entity.PropertyDef;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * 同步写入层的值校验与格式归一：按字段声明的类型解析源系统的脏值，
 * 解析不了的不落库、转 TYPE_ERROR 数据问题工单（"边界上把脏数据变工单"原则）。
 *
 * 支持的归一能力：
 * - 通用：去首尾空白、全角数字/符号转半角
 * - 数字(INT/DECIMAL/MONEY)：千分位与货币符号剥离、transform_config.unit_strip 单位剥离、
 *   transform_config.scale 单位换算（如 万元→元 配 10000）
 * - 日期(DATE)：transform_config.date_format 指定格式优先，其余自动识别
 *   yyyy-MM-dd / yyyy/M/d / yyyy.M.d / yyyyMMdd / yyyy年M月d日（可带时间部分），统一输出 ISO
 * - 布尔(BOOL)：true/false、1/0、Y/N、yes/no、是/否、真/假
 * - ENUM：按字符串归一存原始码值（翻译仍在读取层，补码表即时生效的口径不变）
 */
public final class ValueNormalizer {

    /** error 为 null 表示成功；成功时 value 为归一后的值 */
    public record Result(Object value, String error) {
        public static Result ok(Object v) {
            return new Result(v, null);
        }

        public static Result fail(String msg) {
            return new Result(null, msg);
        }
    }

    private static final Set<String> TRUE_WORDS = Set.of("true", "1", "y", "yes", "是", "真", "on");
    private static final Set<String> FALSE_WORDS = Set.of("false", "0", "n", "no", "否", "假", "off");
    private static final String CURRENCY_CHARS = "¥￥$€£,， ";

    private static final List<DateTimeFormatter> DATE_FORMATS = List.of(
            DateTimeFormatter.ofPattern("yyyy-M-d"),
            DateTimeFormatter.ofPattern("yyyy/M/d"),
            DateTimeFormatter.ofPattern("yyyy.M.d"),
            DateTimeFormatter.ofPattern("yyyyMMdd"),
            DateTimeFormatter.ofPattern("yyyy年M月d日"));

    private static final List<DateTimeFormatter> DATETIME_FORMATS = List.of(
            DateTimeFormatter.ofPattern("yyyy-M-d H:m[:s]"),
            DateTimeFormatter.ofPattern("yyyy/M/d H:m[:s]"),
            DateTimeFormatter.ofPattern("yyyy-M-d'T'H:m[:s]"));

    private ValueNormalizer() {
    }

    public static Result normalize(PropertyDef prop, Object raw) {
        if (raw == null) {
            return Result.ok(null);
        }
        String dataType = prop.getDataType() == null ? "STRING" : prop.getDataType();
        Map<String, Object> cfg = prop.getTransformConfig() == null ? Map.of() : prop.getTransformConfig();
        try {
            return switch (dataType) {
                case "INT" -> normalizeNumber(raw, cfg, true, false);
                case "DECIMAL" -> normalizeNumber(raw, cfg, false, false);
                case "MONEY" -> normalizeNumber(raw, cfg, false, true);
                case "DATE" -> normalizeDate(raw, cfg);
                case "BOOL" -> normalizeBool(raw);
                case "ENUM" -> Result.ok(clean(String.valueOf(raw)));
                default -> raw instanceof String s ? Result.ok(clean(s)) : Result.ok(raw);
            };
        } catch (Exception e) {
            return Result.fail("无法按「" + dataType + "」处理: " + e.getMessage());
        }
    }

    // ---------- 数字 ----------

    private static Result normalizeNumber(Object raw, Map<String, Object> cfg, boolean integer, boolean money) {
        BigDecimal value;
        if (raw instanceof Boolean) {
            return Result.fail("期望数字，拿到布尔值");
        }
        BigDecimal unitFactor = BigDecimal.ONE;
        if (raw instanceof Number n) {
            value = new BigDecimal(n.toString());
        } else {
            String s = clean(String.valueOf(raw));
            if (s.isEmpty()) {
                return Result.ok(null);
            }
            // 带换算率的单位剥离：unit_scale {"万元":10000,"元":1}——剥到哪个单位按哪个换算，
            // 解决同一字段里单位混用（"135万元"与"¥1,200"并存）的真实脏数据
            if (cfg.get("unit_scale") instanceof Map<?, ?> unitScale) {
                String best = null;
                for (Object k : unitScale.keySet()) {
                    String unit = String.valueOf(k);
                    if (!unit.isEmpty() && s.endsWith(unit)
                            && (best == null || unit.length() > best.length())) {
                        best = unit;
                    }
                }
                if (best != null) {
                    unitFactor = new BigDecimal(String.valueOf(unitScale.get(best)));
                    s = s.substring(0, s.length() - best.length()).strip();
                }
            }
            // 纯剥离（不换算）的单位后缀：unit_strip ["台","件","kg"]
            if (cfg.get("unit_strip") instanceof List<?> units) {
                for (Object u : units) {
                    String unit = String.valueOf(u);
                    if (!unit.isEmpty() && s.endsWith(unit)) {
                        s = s.substring(0, s.length() - unit.length()).strip();
                        break;
                    }
                }
            }
            // 货币符号与千分位剥离
            StringBuilder sb = new StringBuilder();
            for (char c : s.toCharArray()) {
                if (money ? CURRENCY_CHARS.indexOf(c) < 0 : (c != ',' && c != '，' && c != ' ')) {
                    sb.append(c);
                }
            }
            s = sb.toString();
            if (s.endsWith("%")) {
                return Result.fail("百分比值请先在源头换算为小数");
            }
            try {
                value = new BigDecimal(s);
            } catch (NumberFormatException e) {
                return Result.fail("不是可识别的数字");
            }
        }
        value = value.multiply(unitFactor);
        // 全局换算：整字段统一单位时用（如整列都是万元 配 scale=10000）
        if (cfg.get("scale") != null) {
            value = value.multiply(new BigDecimal(String.valueOf(cfg.get("scale"))));
        }
        if (integer) {
            if (value.stripTrailingZeros().scale() > 0) {
                return Result.fail("期望整数，拿到小数 " + value);
            }
            return Result.ok(value.longValueExact());
        }
        return Result.ok(value.doubleValue());
    }

    // ---------- 日期 ----------

    private static Result normalizeDate(Object raw, Map<String, Object> cfg) {
        if (!(raw instanceof String)) {
            return Result.fail("日期需要是文本格式");
        }
        String s = clean((String) raw);
        if (s.isEmpty()) {
            return Result.ok(null);
        }
        // 指定格式优先
        if (cfg.get("date_format") != null) {
            try {
                DateTimeFormatter f = DateTimeFormatter.ofPattern(String.valueOf(cfg.get("date_format")));
                return Result.ok(LocalDate.parse(s, f).toString());
            } catch (DateTimeParseException | IllegalArgumentException ignored) {
                // 落到自动识别
            }
        }
        boolean hasTime = s.contains(":");
        if (hasTime) {
            for (DateTimeFormatter f : DATETIME_FORMATS) {
                try {
                    return Result.ok(LocalDateTime.parse(s, f)
                            .format(DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss")));
                } catch (DateTimeParseException ignored) {
                    // 试下一个格式
                }
            }
            // 带时区的 ISO（如 2026-07-01T08:00:00+08:00）
            try {
                return Result.ok(java.time.OffsetDateTime.parse(s)
                        .format(DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss")));
            } catch (DateTimeParseException ignored) {
                // 落到失败
            }
        } else {
            for (DateTimeFormatter f : DATE_FORMATS) {
                try {
                    return Result.ok(LocalDate.parse(s, f).toString());
                } catch (DateTimeParseException ignored) {
                    // 试下一个格式
                }
            }
        }
        return Result.fail("不是可识别的日期格式（支持 2026-07-01、2026/7/1、20260701、2026年7月1日 等）");
    }

    // ---------- 布尔 ----------

    private static Result normalizeBool(Object raw) {
        if (raw instanceof Boolean b) {
            return Result.ok(b);
        }
        if (raw instanceof Number n) {
            double v = n.doubleValue();
            if (v == 1) {
                return Result.ok(true);
            }
            if (v == 0) {
                return Result.ok(false);
            }
            return Result.fail("数字 " + raw + " 无法当作是/否");
        }
        String s = clean(String.valueOf(raw)).toLowerCase(Locale.ROOT);
        if (TRUE_WORDS.contains(s)) {
            return Result.ok(true);
        }
        if (FALSE_WORDS.contains(s)) {
            return Result.ok(false);
        }
        return Result.fail("「" + raw + "」无法当作是/否");
    }

    // ---------- 通用清洗：去空白 + 全角转半角 ----------

    static String clean(String s) {
        String trimmed = s.strip();
        StringBuilder sb = new StringBuilder(trimmed.length());
        for (char c : trimmed.toCharArray()) {
            if (c >= '０' && c <= '９') {
                sb.append((char) (c - '０' + '0'));
            } else if (c == '．') {
                sb.append('.');
            } else if (c == '－') {
                sb.append('-');
            } else if (c == '／') {
                sb.append('/');
            } else if (c == '　') {
                sb.append(' ');
            } else {
                sb.append(c);
            }
        }
        return sb.toString().strip();
    }
}
