package com.onto.demo.service;

import com.onto.demo.common.BizException;
import lombok.Getter;
import lombok.Setter;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.stereotype.Component;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 属性级访问控制策略（语义层的权限面）。
 *
 * <p>敏感级是属性定义上的**语义**（这个字段有多敏感），许可级是角色的属性（这个人能看多敏感的）。
 * 二者比较的结果决定查询链路是否脱敏——判定集中在这一处，对象浏览、检索、agent 视图共用，
 * 不在各查询入口各写一遍。
 *
 * <p>demo 简化：不做登录与会话，角色由请求头 {@code X-Onto-Role} 传入；生产形态应由鉴权链路注入，
 * 并补上行级（对象级）策略与按用途授权。
 */
@Component
@ConfigurationProperties(prefix = "app.access")
@Getter
@Setter
public class AccessPolicy {

    /** 敏感级序：下标越大越敏感 */
    private static final List<String> LEVELS = List.of("PUBLIC", "INTERNAL", "CONFIDENTIAL");

    /** 脱敏后的占位值 */
    public static final String MASK = "***";

    private String defaultRole = "fde";

    private List<Role> roles = new ArrayList<>();

    @Getter
    @Setter
    public static class Role {
        private String code;
        private String name;
        /** 许可级：能看到不高于此级的属性 */
        private String clearance = "PUBLIC";
    }

    /** 未知/空角色回落默认角色；默认角色也没配则按最低许可处理 */
    public Role resolve(String roleCode) {
        String code = roleCode == null || roleCode.isBlank() ? defaultRole : roleCode;
        return roles.stream().filter(r -> r.getCode().equals(code)).findFirst()
                .orElseGet(() -> roles.stream().filter(r -> r.getCode().equals(defaultRole)).findFirst()
                        .orElseGet(() -> {
                            Role fallback = new Role();
                            fallback.setCode(code);
                            fallback.setName(code);
                            fallback.setClearance("PUBLIC");
                            return fallback;
                        }));
    }

    /** 角色的许可级是否覆盖该敏感级 */
    public boolean canSee(Role role, String sensitivity) {
        return rank(role.getClearance()) >= rank(sensitivity);
    }

    private int rank(String level) {
        int i = LEVELS.indexOf(level == null || level.isBlank() ? "PUBLIC" : level);
        if (i < 0) {
            throw new BizException("未知敏感级/许可级: " + level + "，可选 " + LEVELS);
        }
        return i;
    }

    /** 供前端角色切换器与建模工作台下拉使用 */
    public Map<String, Object> describe() {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("default_role", defaultRole);
        m.put("levels", LEVELS);
        m.put("roles", roles.stream().map(r -> Map.of(
                "code", r.getCode(), "name", r.getName(), "clearance", r.getClearance())).toList());
        return m;
    }
}
