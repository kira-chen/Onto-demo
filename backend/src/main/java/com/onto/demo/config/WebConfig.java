package com.onto.demo.config;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.client.RestClient;
import org.springframework.web.servlet.config.annotation.CorsRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

@Configuration
public class WebConfig implements WebMvcConfigurer {

    @Override
    public void addCorsMappings(CorsRegistry registry) {
        registry.addMapping("/**")
                .allowedOriginPatterns("http://localhost:*", "http://127.0.0.1:*")
                .allowedMethods("*");
    }

    /**
     * 回环 RestClient：虚拟属性穿透与连通性探测都走真实 HTTP 调内嵌 mock 源。
     */
    @Bean
    public RestClient selfRestClient(@Value("${app.self-base-url}") String selfBaseUrl) {
        return RestClient.builder().baseUrl(selfBaseUrl).build();
    }
}
