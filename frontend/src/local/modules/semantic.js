/**
 * 语义层可复用件的只读视图（对应 SemanticController）：值类型 / 共享属性类型 / 接口（含声明的属性与实现方）。
 */
import { db } from '../db'
import { route } from '../router'
import { inScope } from '../shared/scope'

export function valueTypes() {
  return db.all('valueType').map((v) => ({
    api_name: v.apiName,
    display_name: v.displayName,
    base_type: v.baseType,
    constraint: db.clone(v.constraintConfig ?? null),
    description: v.description ?? null,
  }))
}

export function sharedPropertyTypes() {
  return db.all('sharedPropertyType').map((s) => {
    const m = {
      api_name: s.apiName,
      display_name: s.displayName,
      data_type: s.dataType,
    }
    if (s.valueTypeId != null) {
      const vt = db.get('valueType', s.valueTypeId)
      if (vt) m.value_type = vt.apiName
    }
    m.description = s.description ?? null
    return m
  })
}

export function interfaces() {
  return db.all('interfaceType').map(interfaceView)
}

function interfaceView(it) {
  const m = {
    api_name: it.apiName,
    display_name: it.displayName,
    description: it.description ?? null,
  }
  m.properties = db
    .find('interfaceProperty', (ip) => ip.interfaceId === it.id)
    .map((ip) => {
      const pm = {}
      const spt = db.get('sharedPropertyType', ip.sharedPropertyTypeId)
      if (spt) {
        pm.shared_property_type = spt.apiName
        pm.display_name = spt.displayName
        pm.data_type = spt.dataType
      }
      pm.required = ip.required ?? null
      return pm
    })
  m.implemented_by = db
    .find('objectTypeInterface', (link) => link.interfaceId === it.id)
    .map((link) => db.get('objectTypeDef', link.objectTypeId)?.apiName ?? null)
    .filter((x) => x != null)
  return m
}

route('GET', '/api/value-types', ({ scope }) => valueTypes().filter((v) => !scope || scope.valueTypeApis.has(v.api_name)))
route('GET', '/api/shared-property-types', ({ scope }) => sharedPropertyTypes().filter((v) => !scope || scope.sharedPropApis.has(v.api_name)))
route('GET', '/api/interfaces', ({ scope }) => interfaces().filter((v) => !scope || scope.interfaceApis.has(v.api_name)))
