package com.onto.demo.service;

import org.springframework.stereotype.Service;

import java.util.LinkedHashSet;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 派生属性的受限表达式求值：仅支持 数字 / 属性标识符 / + - * / ( )。
 * 不走脚本引擎，无注入面。
 */
@Service
public class DeriveService {

    private static final Pattern IDENT = Pattern.compile("[A-Za-z_][A-Za-z0-9_]*");

    /** 公式引用到的属性 api_name 集合（依赖分析 / 发布校验用） */
    public Set<String> dependencies(String formula) {
        Set<String> deps = new LinkedHashSet<>();
        if (formula == null) {
            return deps;
        }
        Matcher m = IDENT.matcher(formula);
        while (m.find()) {
            deps.add(m.group());
        }
        return deps;
    }

    /** 用给定属性值求值；依赖值缺失或非数值时抛 IllegalArgumentException */
    public double evaluate(String formula, Map<String, Object> vars) {
        return new Parser(formula, vars).parse();
    }

    private static final class Parser {
        private final String src;
        private final Map<String, Object> vars;
        private int pos;

        Parser(String src, Map<String, Object> vars) {
            this.src = src == null ? "" : src;
            this.vars = vars;
        }

        double parse() {
            double v = expr();
            skipWs();
            if (pos < src.length()) {
                throw new IllegalArgumentException("公式在位置 " + pos + " 存在无法解析的内容");
            }
            return v;
        }

        private double expr() {
            double v = term();
            while (true) {
                skipWs();
                if (eat('+')) {
                    v += term();
                } else if (eat('-')) {
                    v -= term();
                } else {
                    return v;
                }
            }
        }

        private double term() {
            double v = factor();
            while (true) {
                skipWs();
                if (eat('*')) {
                    v *= factor();
                } else if (eat('/')) {
                    v /= factor();
                } else {
                    return v;
                }
            }
        }

        private double factor() {
            skipWs();
            if (eat('(')) {
                double v = expr();
                skipWs();
                if (!eat(')')) {
                    throw new IllegalArgumentException("缺少右括号");
                }
                return v;
            }
            if (eat('-')) {
                return -factor();
            }
            int start = pos;
            if (pos < src.length() && (Character.isDigit(src.charAt(pos)) || src.charAt(pos) == '.')) {
                while (pos < src.length() && (Character.isDigit(src.charAt(pos)) || src.charAt(pos) == '.')) {
                    pos++;
                }
                return Double.parseDouble(src.substring(start, pos));
            }
            Matcher m = IDENT.matcher(src);
            if (m.find(pos) && m.start() == pos) {
                String name = m.group();
                pos = m.end();
                Object v = vars.get(name);
                if (v == null) {
                    throw new IllegalArgumentException("依赖属性无值: " + name);
                }
                try {
                    return Double.parseDouble(String.valueOf(v));
                } catch (NumberFormatException e) {
                    throw new IllegalArgumentException("依赖属性非数值: " + name + "=" + v);
                }
            }
            throw new IllegalArgumentException("公式在位置 " + pos + " 无法解析");
        }

        private boolean eat(char c) {
            skipWs();
            if (pos < src.length() && src.charAt(pos) == c) {
                pos++;
                return true;
            }
            return false;
        }

        private void skipWs() {
            while (pos < src.length() && Character.isWhitespace(src.charAt(pos))) {
                pos++;
            }
        }
    }
}
