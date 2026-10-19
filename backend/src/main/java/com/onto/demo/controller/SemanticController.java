package com.onto.demo.controller;

import com.onto.demo.common.ResultVO;
import com.onto.demo.entity.InterfaceType;
import com.onto.demo.repository.InterfacePropertyRepository;
import com.onto.demo.repository.InterfaceTypeRepository;
import com.onto.demo.repository.ObjectTypeInterfaceRepository;
import com.onto.demo.repository.SharedPropertyTypeRepository;
import com.onto.demo.repository.ValueTypeRepository;
import lombok.RequiredArgsConstructor;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 语义层可复用件的只读视图：值类型 / 共享属性类型 / 接口（含声明的属性与实现方）。
 */
@RestController
@RequestMapping("/api")
@RequiredArgsConstructor
public class SemanticController {

    private final ValueTypeRepository valueTypeRepo;
    private final SharedPropertyTypeRepository sharedPropertyRepo;
    private final InterfaceTypeRepository interfaceRepo;
    private final InterfacePropertyRepository interfacePropertyRepo;
    private final ObjectTypeInterfaceRepository objectTypeInterfaceRepo;
    private final com.onto.demo.repository.ObjectTypeDefRepository objectTypeRepo;

    @GetMapping("/value-types")
    public ResultVO<List<Map<String, Object>>> valueTypes() {
        return ResultVO.ok(valueTypeRepo.findAll().stream().map(v -> {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("api_name", v.getApiName());
            m.put("display_name", v.getDisplayName());
            m.put("base_type", v.getBaseType());
            m.put("constraint", v.getConstraintConfig());
            m.put("description", v.getDescription());
            return m;
        }).toList());
    }

    @GetMapping("/shared-property-types")
    public ResultVO<List<Map<String, Object>>> sharedPropertyTypes() {
        return ResultVO.ok(sharedPropertyRepo.findAll().stream().map(s -> {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("api_name", s.getApiName());
            m.put("display_name", s.getDisplayName());
            m.put("data_type", s.getDataType());
            if (s.getValueTypeId() != null) {
                valueTypeRepo.findById(s.getValueTypeId())
                        .ifPresent(vt -> m.put("value_type", vt.getApiName()));
            }
            m.put("description", s.getDescription());
            return m;
        }).toList());
    }

    @GetMapping("/interfaces")
    public ResultVO<List<Map<String, Object>>> interfaces() {
        return ResultVO.ok(interfaceRepo.findAll().stream().map(this::interfaceView).toList());
    }

    private Map<String, Object> interfaceView(InterfaceType it) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("api_name", it.getApiName());
        m.put("display_name", it.getDisplayName());
        m.put("description", it.getDescription());
        m.put("properties", interfacePropertyRepo.findByInterfaceId(it.getId()).stream().map(ip -> {
            Map<String, Object> pm = new LinkedHashMap<>();
            sharedPropertyRepo.findById(ip.getSharedPropertyTypeId()).ifPresent(spt -> {
                pm.put("shared_property_type", spt.getApiName());
                pm.put("display_name", spt.getDisplayName());
                pm.put("data_type", spt.getDataType());
            });
            pm.put("required", ip.getRequired());
            return pm;
        }).toList());
        m.put("implemented_by", objectTypeInterfaceRepo.findByInterfaceId(it.getId()).stream()
                .map(link -> objectTypeRepo.findById(link.getObjectTypeId())
                        .map(t -> t.getApiName()).orElse(null))
                .filter(java.util.Objects::nonNull).toList());
        return m;
    }
}
