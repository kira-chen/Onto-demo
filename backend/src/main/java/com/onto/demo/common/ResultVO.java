package com.onto.demo.common;

import lombok.Getter;

/**
 * 统一响应格式。
 */
@Getter
public class ResultVO<T> {

    private final int code;
    private final String message;
    private final T data;

    private ResultVO(int code, String message, T data) {
        this.code = code;
        this.message = message;
        this.data = data;
    }

    public static <T> ResultVO<T> ok(T data) {
        return new ResultVO<>(0, "success", data);
    }

    public static <T> ResultVO<T> ok() {
        return new ResultVO<>(0, "success", null);
    }

    public static <T> ResultVO<T> fail(int code, String message) {
        return new ResultVO<>(code, message, null);
    }
}
