package com.onto.demo.service;

/**
 * 公司名归一化 + 相似度（身份归户的模糊匹配证据）。
 */
public final class NameSimilarity {

    private static final String[] SUFFIXES = {
            "股份有限公司", "有限责任公司", "有限公司", "股份公司", "集团", "股份", "公司"
    };

    private NameSimilarity() {
    }

    /** 去空白/标点/常见公司后缀 */
    public static String normalize(String name) {
        if (name == null) {
            return "";
        }
        String s = name.replaceAll("[\\s()（）\\-·.,，。]", "");
        for (String suffix : SUFFIXES) {
            if (s.endsWith(suffix)) {
                s = s.substring(0, s.length() - suffix.length());
                break;
            }
        }
        return s;
    }

    /** 归一化后 Levenshtein 相似度，0~1 */
    public static double similarity(String a, String b) {
        String na = normalize(a);
        String nb = normalize(b);
        if (na.isEmpty() || nb.isEmpty()) {
            return 0;
        }
        if (na.equals(nb)) {
            return 1;
        }
        int max = Math.max(na.length(), nb.length());
        return 1.0 - (double) levenshtein(na, nb) / max;
    }

    private static int levenshtein(String a, String b) {
        int[] prev = new int[b.length() + 1];
        int[] curr = new int[b.length() + 1];
        for (int j = 0; j <= b.length(); j++) {
            prev[j] = j;
        }
        for (int i = 1; i <= a.length(); i++) {
            curr[0] = i;
            for (int j = 1; j <= b.length(); j++) {
                int cost = a.charAt(i - 1) == b.charAt(j - 1) ? 0 : 1;
                curr[j] = Math.min(Math.min(curr[j - 1] + 1, prev[j] + 1), prev[j - 1] + cost);
            }
            int[] tmp = prev;
            prev = curr;
            curr = tmp;
        }
        return prev[b.length()];
    }
}
