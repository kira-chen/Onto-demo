package com.onto.demo;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.scheduling.annotation.EnableScheduling;

@EnableScheduling
@SpringBootApplication
public class OntoDemoApplication {

    public static void main(String[] args) {
        SpringApplication.run(OntoDemoApplication.class, args);
    }
}
