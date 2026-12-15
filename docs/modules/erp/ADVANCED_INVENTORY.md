# Advanced Inventory — Zaping ERP

**Módulo:** ERP Core / Inventory
**Alcance:** Inventory, Equipment y Healthcare Case Logistics
**STATUS:** `DESIGNED / APPROVED`
**IMPLEMENTATION:** `NOT IMPLEMENTED`
**Responsable:** Zaping ERP Team

---

# 1. Propósito y estado

Este documento es la fuente canónica del diseño aprobado para Advanced
Inventory. Define el modelo objetivo para representar ubicación, existencia,
disponibilidad, transferencias, activos reutilizables y trazabilidad.

La aprobación del diseño no cambia el comportamiento actual ni autoriza una
migración. La capacidad completa permanece:

```text
DESIGNED / APPROVED
NOT IMPLEMENTED
```

El comportamiento CURRENT continúa gobernado por `INVENTORY.md`,
`EQUIPMENT.md` y los ADR aplicables. Este documento no implica cambios en
frontend, backend, Prisma, migrations, tests ni dependencias.

---

# 2. Jerarquía organizacional y física

La jerarquía operacional objetivo es:

```text
Company
└── Branch
    └── Warehouse
        └── StorageLocation
```

Ejemplo:

```text
INSAP
├── Hermosillo
│   └── Almacén Principal
└── Nogales
    └── Almacén Principal
```

Reglas:

```text
Company
→ propietaria de la operación y de la existencia

Branch
→ unidad operacional de la Company

Warehouse
→ instalación logística perteneciente a una Branch

StorageLocation
→ ubicación física o lógica operativa dentro de un Warehouse
```

`InventoryLocation` es la capacidad arquitectónica de ubicación aceptada por
ADR-014. `StorageLocation` es el término operacional visible para una
ubicación de almacenamiento.

La ubicación física pertenece a la existencia, no al catálogo de Product.
Nunca deben utilizarse como fuente de ubicación real:

```text
Product.location
Product.locationId
```

---

# 3. Product, SKU y uso operacional

`Product` continúa representando el catálogo y el modelo comercial. `SKU` es
el identificador operativo visible que debe acompañar las experiencias de
inventario, recepción, surtido, transferencia y trazabilidad.

Cuando aplique, la existencia debe conservar:

```text
lot
expirationDate
```

Los lotes no deben mezclarse en una posición que elimine la trazabilidad
requerida por el Product.

El uso operacional del Product se clasifica como:

```text
ProductOperationalUse
├── SALE
├── CASE_USE
└── BOTH
```

```text
SALE
→ consumo o fulfillment comercial

CASE_USE
→ preparación, uso o logística de Healthcare Case

BOTH
→ puede participar en ambos workflows
```

Esta clasificación orienta el workflow; no convierte un uso de Case en una
salida comercial.

---

# 4. Storage Locations e InventoryPosition

Una `StorageLocation` identifica dónde puede encontrarse físicamente una
existencia propiedad de la Company. Puede representar, según el diseño
operacional aprobado, almacén, staging, inspección, cuarentena u otra
ubicación controlada.

`InventoryPosition` es el saldo operacional actual de una existencia en una
ubicación. Conceptualmente conserva:

```text
Company / Branch / Warehouse / StorageLocation
+ Product / SKU
+ lot cuando aplique
+ expirationDate cuando aplique
+ asset cuando aplique
= current operational balance
```

`InventoryPosition` responde cuánto existe ahora en una ubicación. No
reemplaza el historial de movimientos y no es un input libre para editar
stock.

Para activos reutilizables, la identidad individual de `EquipmentAsset` se
conserva aunque la cantidad operacional sea unitaria o no se modele como una
posición cuantitativa ordinaria.

---

# 5. InventoryMovement y Inventory Ledger V2

`InventoryMovement` es el ledger histórico inmutable. Una vez confirmado, no
se edita ni se elimina para cambiar la historia; una corrección se expresa
mediante nuevos movimientos autorizados.

El ledger debe preservar como mínimo:

```text
SKU
Product
lot cuando aplique
expirationDate cuando aplique
branch
warehouse
storage location
quantity
direction
sourceType
sourceId
user
date
```

La dirección de cada entrada del ledger es únicamente:

```text
IN
OUT
```

```text
IN
→ la existencia entra a una posición

OUT
→ la existencia sale de una posición o deja la propiedad de la Company
```

`sourceType` y `sourceId` expresan el significado de negocio y el documento u
operación que originó el movimiento. No se debe crear un enum gigante de tipos
de movimiento específicos para cada workflow.

`InventoryPosition` es el balance actual; `InventoryMovement` es la evidencia
histórica. El balance debe poder reconciliarse contra el ledger.

---

# 6. Relocation, Transfer y recepción

`InventoryRelocation` representa un movimiento físico interno, normalmente
dentro del mismo Warehouse, entre dos StorageLocations. `InventoryTransfer`
representa el traslado entre Warehouses, Branches o contextos de custodia que
requieren una operación de transferencia explícita.

Ambos conservan la propiedad de la Company y se materializan en el ledger
mediante entradas relacionadas:

```text
origen
→ OUT

destino
→ IN
```

La operación de negocio —`InventoryRelocation` o `InventoryTransfer`— da el
significado; `direction` conserva la semántica mínima del ledger. Por ello un
traslado no es una venta ni una salida definitiva y no debe decrementar dos
veces la existencia agregada.

Una recepción física sigue el patrón:

```text
Purchase Receipt
→ IN
→ Warehouse / StorageLocation
```

Una salida comercial, consumo o disposición definitiva sigue el patrón:

```text
posición origen
→ OUT
→ Sale / Delivery / Case disposition según corresponda
```

---

# 7. InventoryReservation y disponibilidad

`InventoryReservation` representa una reclamación lógica sobre existencia
comprometida. Una reserva:

```text
afecta availability
no crea InventoryMovement
no cambia la posición física
```

El movimiento se crea únicamente cuando ocurre el movimiento físico real.
Una separación física o staging sí requiere la operación física
correspondiente, normalmente `InventoryRelocation` o `InventoryTransfer`.

La disponibilidad debe derivarse de la combinación de posiciones elegibles,
reservas, lote/caducidad, condición y reglas operacionales. `Product.stock`
no debe interpretarse como disponibilidad inmediata por ubicación.

---

# 8. Estrategia de transición de Product.stock

La transición debe ser incremental y reconciliable:

```text
1. conservar Product.stock como agregado CURRENT compatible;
2. introducir posiciones y movimientos location-aware;
3. reconciliar el agregado contra InventoryPosition / ledger;
4. migrar consumidores a consultas de posición y disponibilidad;
5. retirar la dependencia anterior solo después de paridad verificada.
```

Durante la transición:

```text
Product.stock
→ aggregate projection de existencia propiedad de la Company
```

No representa por sí solo Warehouse, StorageLocation, reserva, custodia,
condición ni disponibilidad inmediata.

---

# 9. Reusable assets y Equipment derived availability

`EquipmentAsset` representa una unidad física reutilizable y mantiene una
identidad individual distinta de `Product` y de la cantidad agregada.

La disponibilidad de Equipment es derivada. No existe un booleano
`isAvailable` como source of truth. El evaluador debe considerar, cuando
aplique:

```text
lifecycle
condition
warehouse / storage location / custody
case assignment
tender assignment
maintenance
transfer
reservation
```

El estado V1 actual de Core Equipment puede seguir respondiendo con sus hechos
implementados, principalmente `lifecycle` y `condition`. La disponibilidad
operacional avanzada compone además las restricciones de ubicación,
asignación, transferencia, reserva y mantenimiento.

`Equipment Maintenance` es un workflow independiente. Puede bloquear la
disponibilidad derivada, pero no debe simularse con un campo improvisado en
`EquipmentAsset` ni mezclarse con el ledger de inventario.

---

# 10. Healthcare traceability y Case Logistics

Healthcare consume Inventory mediante una frontera explícita de Case
Logistics. La preparación, staging, custodia, retorno e inspección conservan
la propiedad de la Company y se representan como cambios internos de posición
cuando exista la capacidad.

```text
Warehouse
→ InventoryTransfer / InventoryRelocation
→ Case staging
→ InventoryTransfer / InventoryRelocation
→ Technician custody
→ Return / Inspection
→ posición disponible o disposición
```

Solo el consumo o la disposición definitiva produce `OUT` cuando corresponda.
Las asignaciones de Case y el detalle de custodia siguen perteneciendo a
Healthcare; Inventory conserva la verdad de cantidad, posición y movimiento.

Toda experiencia operativa debe poder preservar y mostrar:

```text
SKU
Product
lot
expiration date
branch
warehouse
storage location
quantity
asset when applicable
operation source
user
date
```

---

# 11. Invariantes de diseño

```text
la ubicación pertenece a la existencia física;
Product.location y Product.locationId no son ubicación física real;
InventoryMovement es un ledger histórico inmutable;
InventoryPosition es el balance operacional actual;
reservations afectan availability, no el ledger físico;
la dirección del ledger es IN u OUT;
sourceType / sourceId expresan significado de negocio;
un traslado interno conserva ownership;
Equipment availability es derivada;
Equipment Maintenance es workflow independiente.
```

La implementación deberá conservar tenant isolation, autorización, atomicidad,
idempotencia y reconciliación. El detalle técnico, schema y migrations
requieren diseño posterior y revisión independiente.

---

# 12. Backlog y fuente de ejecución

Los items accionables de Advanced Inventory y Equipment se registran en
[`PROJECT_BOARD.md`](../../project/PROJECT_BOARD.md). La secuencia estratégica
se mantiene en [`ROADMAP.md`](../../project/ROADMAP.md). Este documento define
el diseño aprobado y no inventa versiones ni fechas de entrega.

Documentación relacionada:

```text
INVENTORY.md
EQUIPMENT.md
ADR-002 — Inventory Movements
ADR-013 — Inventory Custody & Case Logistics
ADR-014 — Inventory Locations and Internal Transfers
Healthcare Case Logistics
```

---

# 13. Estado final

```text
Advanced Inventory design
→ DESIGNED / APPROVED

Advanced Inventory implementation
→ NOT IMPLEMENTED

Product.stock transition
→ DESIGNED / NOT IMPLEMENTED

InventoryMovement immutability
→ required by design
```

Aceptar este documento no inicia UX, implementación, migraciones ni pruebas.


## INV-V2-01 — Incremento de configuración organizacional (#309)

Contrato de INV-V2-01 integrado (sin despliegue productivo): el catálogo y las existencias continúan perteneciendo a una única Company. Una sucursal admite varios almacenes y cada almacén puede contener cualquier categoría de material; las ubicaciones internas son opcionales. La configuración no asigna ni mueve stock histórico. Se crean una sucursal PRINCIPAL y un almacén GENERAL para empresas existentes mediante una migración aditiva y para altas realizadas mediante AuthService.register y CompaniesService; cada nueva sucursal creada desde la API recibe su almacén GENERAL. Los flujos de creación directa de empresas (fixtures/seeds u otros escritores) deben revisarse antes de habilitar la operación multisucursal. Los códigos son estables y únicos dentro del ámbito correspondiente; los nombres se pueden editar. No se habilita eliminación, cambio de padre ni permisos de operación de stock en este incremento.

API de administración restringida a ADMIN de la empresa autenticada: GET /organization; POST /organization/branches; POST /organization/branches/:id/warehouses; POST /organization/warehouses/:id/locations; PATCH /organization/branches/:id, /organization/warehouses/:id y /organization/locations/:id. POST admite code y name; PATCH solo name. El tenant proviene del JWT validado, nunca del cuerpo. FKs compuestas impiden relaciones entre empresas. La autorización multisucursal y las posiciones físicas se incorporarán en incrementos posteriores.

La migración de INV-V2-01 fue validada en PostgreSQL aislado; no se autoriza aplicarla a bases persistentes. No cambia InventoryPosition, Product.stock ni los efectos históricos. La interfaz de configuración de empresa incorpora una sección de sucursales y almacenes para altas y edición de nombres. QA 8/8 y seguridad API 12/12 aprobados; PR #310 integrado, CI de main y QA 4/4 en 38d8569. Véase evidencia del Issue #309.


## INV-V2-02 — Permisos multisucursal (#311)

Incremento en desarrollo. El rol determina las acciones; la sucursal principal determina contexto, y una concesión por usuario determina dónde se puede consultar u operar. No hay bypass implícito para ADMIN sobre operaciones físicas futuras; la administración de empresa y usuarios conserva su autorización empresarial actual. Una fila UserBranchAccess implica consulta; no se guardan filas sin consulta. La operación es adicional. Sin configuración primaria, el contexto propio no expone sucursales. La primaria debe pertenecer a la misma Company y tener una concesión consultable. No se cambia el stock ni se filtran flujos legados en este incremento.

La migración inicializa usuarios existentes en PRINCIPAL cuando existe, con consulta/operación limitada por RBAC. Triggers de alta de User aplican el mismo valor predeterminado en registro, alta administrativa y fixtures; empresas creadas directamente sin PRINCIPAL permanecen sin configurar, no se infiere otra sucursal. Restricciones compuestas por tenant, CHECK de consulta y FK diferible SQL User_primary_branch_access_fkey protegen la integridad incluso fuera de la API. La FK diferible y los triggers se conservan explícitamente en migraciones SQL. La edición usa revisión esperada (compare-and-swap), reemplazo transaccional y auditoría append-only con actor, antes/después y revisión. La configuración vigente se lee del servidor, no de claims de JWT; las revocaciones aplican a solicitudes posteriores, no cancelan operaciones ya iniciadas. Los futuros writers físicos requieren una regla de bloqueo dentro de su transacción para coordinación con revocación.

API: GET/PATCH /users/:id/branch-access (ADMIN); GET /branch-access/me (usuario autenticado, solo concesiones propias); servicio reusable requireBranch complementa RBAC. PATCH requiere version, primaryBranchId (null solamente sin concesiones) y grants [{branchId, canRead:true, canOperate:boolean}]. Un máximo de 1000 concesiones por solicitud evita cargas ilimitadas. Versión obsoleta: 409. Referencia a otra empresa: 404; falta de rol/alcance: 403. La UI de Usuarios ofrece la acción independiente Permisos multisucursal con guardado atómico de la configuración (sin mezclar cambios de perfil y permisos), y personalización opcional al crear usuario mediante branchAccess en POST /users, en la misma transacción del alta. Si se omite, se conserva el valor predeterminado del trigger. Pruebas de aceptación pendientes; no habilitar operación multisucursal ni migraciones persistentes.


## INV-V2-03 — Selector de contexto multisucursal (#313)

Candidato de implementación, no liberado. El selector de AppHeader consume GET /branch-access/me mediante un provider separado de la sesión JWT. La selección activa es una preferencia local aislada por Company/usuario, restaurada únicamente si el servidor confirma consulta; de otro modo se usa la primaria autorizada. No se elige una sucursal arbitraria, no se ofrece Todas las sucursales y ADMIN no recibe concesiones implícitas. El indicador distingue consulta/operación sin ampliar el rol. El contexto se revalida al iniciar, abrir el selector, recuperar foco y editar permisos propios; una solicitud fallida no conserva permisos visibles como vigentes. El cierre de sesión limpia la preferencia; los resultados tardíos se descartan al cambiar identidad/sesión. El contexto no se transmite a escritores ni filtra inventario, y el selector lo advierte. Sin migraciones, endpoints nuevos, activación de flags ni despliegue. CI y QA del SHA candidato pendientes. INV-V2-02 cerrado en #311 con CI de main del SHA compartido y excepción explícita por ejecución QA independiente NOT_RUN.

## INV-V2-04 — Physical Position Foundation (#315)

**Estado:** DONE / MERGED / QA CI PASS — 2026-12-09.

**Milestone:** M2 — Inventory Core.

**Estrategia:** Expand / Migrate / Activate. Este incremento cubre exclusivamente Expand.

### Contrato implementado

- Incorporación de `warehouseId` y `storageLocationId` como dimensiones opcionales de `InventoryPosition`.
- Branch derivada de Warehouse, sin duplicar `branchId`.
- Integridad referencial compuesta por Company, Warehouse y StorageLocation.
- Evolución de los índices únicos parciales AVAILABLE para distinguir almacén, ubicación, lote y caducidad.
- Preservación de la identidad CUSTODY y sus restricciones existentes.
- Prohibición de modificar directamente las dimensiones de ubicación de una posición existente.
- Barrera SQL validada `InventoryPosition_location_activation_check`, que impide crear posiciones localizadas en los flujos operativos actuales.

### Compatibilidad histórica

La migración `20261208000100_add_inventory_position_foundation` es aditiva respecto a los datos existentes.

No realiza backfill, distribución de existencias ni modificación de IDs, cantidades, revisiones, efectos o hashes históricos.

Se conservan `PositionKey`, `positionIdentity`, `physicalRequestHash` V1, la autoridad de inventario existente y los contratos de los lectores y escritores productivos.

### Evidencia de validación local — 2026-12-08

- PostgreSQL 16: integridad referencial, unicidad, restricciones de ubicación y custodia, guarda de identidad y restauración de barrera mediante rollback: PASS.
- Upgrade de 64 a 65 migraciones: PASS.
- Fresh installation de 0 a 65 migraciones: PASS.
- Equivalencia estructural Fresh / Upgrade: PASS.
- Preservación de datos históricos mediante snapshots: PASS.
- Replay histórico V1: 6/6 PASS.
- Inventory: 310/310 PASS.
- Healthcare: 1869/1869 PASS.
- Sales: 124/124 PASS.
- Purchases: 224/224 PASS.
- ESLint, TypeScript y NestJS Build: PASS.

Las ejecuciones unitarias acumuladas suman 2527 pruebas aprobadas; existen suites compartidas entre patrones de ejecución.

### Automatización

El runner `app/api/test/inventory-position-foundation.run.cjs` reproduce la instalación histórica, preparación de fixtures, actualización, pruebas de integridad, replay y equivalencia estructural sobre PostgreSQL 16 desechable con almacenamiento tmpfs.

Ejecución automatizada local: PASS.

El job Inventory V2 Foundation está integrado al workflow CI y usa una base desechable independiente de las utilizadas por otros jobs. Las validaciones del candidato, del pull request, de main y de QA concluyeron satisfactoriamente.

El runner está asociado al contrato histórico de las migraciones 64 y 65. Los incrementos posteriores deberán revisar su compatibilidad cuando evolucionen las dimensiones físicas o la barrera de activación.

### Límites operativos

Este incremento no habilita inventario multisucursal, consultas por almacén, asignación de existencias, transferencias ni escritores localizados.

La eliminación de la barrera requiere un incremento independiente, adaptación de consumidores, autorización transaccional, reconciliación y aprobación explícita.

No se han aplicado migraciones a bases persistentes ni habilitado flags operativos.

### Cierre de integración — 2026-12-09

- [Issue #315](https://github.com/gclp96/Zaping/issues/315): CLOSED AS COMPLETED.
- [PR #316](https://github.com/gclp96/Zaping/pull/316): MERGED.
- Target aprobado y completado: 8 SP.
- Acceptance Criteria: 11/11 PASS.
- Quality Gates: 9/9 PASS.
- Commit de implementación: `19bd1956447b059279a847bb91be9202b887a471`.
- Commit correctivo: `82a116e9c5a5a5c9e810b1007a91e3e6c8bd84e6`.
- Merge commit: `5b53b113461f500ce55bcf37de9a403ceeaae92e`.
- Main y QA sincronizados en el checkpoint de cierre, con divergencia 0/0.

| Workflow | Run | Resultado |
| --- | --- | --- |
| Candidate push | [48353192898](https://github.com/gclp96/Zaping/actions/runs/48353192898) | 5/5 PASS |
| Pull Request | [48353216331](https://github.com/gclp96/Zaping/actions/runs/48353216331) | 5/5 PASS |
| Main | [48358712502](https://github.com/gclp96/Zaping/actions/runs/48358712502) | 5/5 PASS |
| QA Integration | [48361571094](https://github.com/gclp96/Zaping/actions/runs/48361571094) | 5/5 PASS |

Las cuatro ejecuciones finales posteriores a FIX-01 suman 20/20 checks aprobados. El historial de CI incluye ejecuciones fallidas anteriores a la corrección.

### INV-V2-04-FIX-01 — Compatibilidad con S1

El cliente Prisma generado desde el esquema actual incluía columnas de `InventoryPosition` ausentes en el esquema histórico S1. La intervención excepcional y autorizada de Codex se limitó a `app/api/test/qa-ab-01.run.cjs`. El correctivo usó proyecciones explícitas compatibles con S1 y reforzó la aserción del CHECK de PostgreSQL para exigir el SQLSTATE `23514` y el nombre de la restricción esperada en el diagnóstico. FIX-01 no introdujo cambios productivos ni migraciones adicionales.

- Historical upgrade pre-S1: 9/9 PASS.
- Pruebas de seguridad del runner: 10/10 PASS.
- Replay histórico INV-V2-04: 6/6 PASS.

### Alcance de la evidencia de cierre

El cierre acredita la integración del código y la validación mediante CI y PostgreSQL desechable. No acredita despliegue productivo, migración de la base QA persistente ni validación del runtime sobre esa base. La cobertura de Healthcare no constituye una certificación exhaustiva de sus consumidores indirectos. La barrera SQL `InventoryPosition_location_activation_check` sigue vigente y el inventario multisucursal permanece sin activación operativa. Los incrementos posteriores deberán revisar la compatibilidad del runner histórico de las migraciones 64 y 65. [Evidencia de cierre del issue #315](https://github.com/gclp96/Zaping/issues/315#issuecomment-7560840689)

## INV-V2-05 — Location-Aware Contracts

**Estado:** DONE / MERGED · **Milestone:** M2 · **Entrega:** 5 SP · **Cierre:** 2026-12-10.

Implementación `b2254c5`, integrada mediante el PR #318 en `46df362d997b43756b34d45cddbb1f9fd752953b`. Diff de implementación de 15 archivos, +479/−28. `main`, `qa/integration` y `feat/inventory-v2` quedaron sincronizadas en el SHA de merge, con divergencia 0/0. [PR #318](https://github.com/gclp96/Zaping/pull/318)

### Contrato implementado

- `AVAILABLE` admite una clave legada, un almacén o un almacén con ubicación. Ambos IDs se validan como UUID y la ubicación requiere almacén. `CUSTODY` conserva ambas dimensiones nulas.
- La clave localizada incorpora la tupla `["LOCATION", warehouseId, storageLocationId]`. Las claves legadas conservan su identidad y serialización, incluida la omisión de los campos de ubicación nulos. El hash es V2 cuando la intención normalizada contiene un destino localizado. Débitos y conteos por ID conservan el hash V1 sin consultar posiciones vigentes.
- Los escritores actuales rechazan destinos localizados antes del replay operativo y fuentes localizadas al verificar las posiciones bloqueadas. El repositorio acota coincidencias V1 con ambos campos nulos y protege las escrituras directas. Ventas limita sus fuentes y evidencia a V1. Corrección verifica el origen disponible original antes de compensar y Apertura valida sus posiciones contra el manifiesto V1. Sus hashes propios se conservan.

### Revisión y validación

- **AC-01 a AC-09:** 9/9 LOCAL PASS. Revisión independiente **APPROVED**, registrada en el PR. **CR-01 RESOLVED** con el rechazo en la invocación directa de `classifyCommittedEffect()` antes de consultar el efecto. **CR-02 RESOLVED** con la canonicalización a minúsculas de los UUID de ubicación después de validarlos, preservando V1. [Registro de revisión](https://github.com/gclp96/Zaping/pull/318)
- **Pruebas locales:** 248/248 pruebas focalizadas iniciales, 9/9 del upgrade S1 en PostgreSQL desechable y 11/11 de las guardas del runner. Después de las correcciones, 45/45 en la suite focalizada, incluidos los 4/4 hashes dorados V1. Las ejecuciones se solapan. El runner local S1 se ejecutó antes de las correcciones. Lint focalizado, typecheck y `git diff --check` aprobados. Build del backend aprobado antes de las correcciones.

| Etapa | Ejecución de CI | Resultado |
| --- | --- | --- |
| Candidato `b2254c5` | [48616353770](https://github.com/gclp96/Zaping/actions/runs/48616353770) | 5/5 PASS |
| PR #318 | [48617168876](https://github.com/gclp96/Zaping/actions/runs/48617168876) | 5/5 PASS |
| `main` en el SHA de merge | [48621069654](https://github.com/gclp96/Zaping/actions/runs/48621069654) | 5/5 PASS |
| `qa/integration` en el SHA de merge | [48621500324](https://github.com/gclp96/Zaping/actions/runs/48621500324) | 5/5 PASS |
| `feat/inventory-v2` en el SHA de merge | [48621584729](https://github.com/gclp96/Zaping/actions/runs/48621584729) | 5/5 PASS |

### Restricciones operativas

- El cierre corresponde a la integración del contrato. Las operaciones localizadas siguen bloqueadas. El esquema, las migraciones, los datos persistentes y los flags permanecieron intactos. El cierre se realizó sin backfill, redistribución de stock ni despliegue productivo. El dispatcher automatizado sigue deshabilitado.
- La activación requiere autorización independiente, reglas de acceso por empresa y sucursal, adecuación de escritores y lectores por ubicación, y un plan aprobado para el stock legado. La barrera `InventoryPosition_location_activation_check` sigue vigente.

## INV-V2-06 — Legacy Location Readiness & Reconciliation (#319)

**Estado:** DONE / MERGED / QA CI PASS.

**Milestone:** M2 — Inventory Core.

**Estimación y entrega:** 5 SP.

**Fecha de validación local:** 2026-12-11.

**Fecha de integración:** 2026-12-11.

**Fecha de cierre técnico:** 2026-12-12.

**Issue:** [#319](https://github.com/gclp96/Zaping/issues/319).

**PR:** [#320](https://github.com/gclp96/Zaping/pull/320).

### Contrato implementado

- Diagnóstico interno de preparación para la futura distribución física
  del inventario por almacén y ubicación.
- Resolución de autoridad mediante InventoryAuthorityResolver.
- Snapshot PostgreSQL READ ONLY con aislamiento RepeatableRead.
- Autoridades LEGACY y CUTOVER bloqueadas sin evaluación física.
- Reconciliación de Product.stock contra existencias físicas QUANTITY,
  incluyendo AVAILABLE y CUSTODY.
- Reconciliación de InventoryBatch.availableQuantity contra posiciones
  AVAILABLE, independientemente de caducidad y actividad.
- Identificación de posiciones AVAILABLE positivas sin almacén asignado.
- Preservación de identidad, cantidad, revisión, lote, caducidad
  y contexto de custodia.
- Identificación de almacenes y ubicaciones existentes por Company.
- Clasificación determinista READY, REVIEW y BLOCKED.
- Precedencia de hallazgos bloqueantes sobre hallazgos de revisión.
- Agregación exacta mediante bigint y serialización de cantidades
  agregadas como strings.
- Rechazo de fuentes con relaciones inconsistentes entre entidades.
- activationAuthorized permanece siempre en false.

### Interpretación del diagnóstico

- READY: no existen bloqueos o pendientes detectados dentro del alcance.
- REVIEW: existen posiciones AVAILABLE positivas sin ubicación asignada.
- BLOCKED: autoridad no física, discrepancias, cantidades inválidas,
  posiciones localizadas inesperadas, tracking incompatible
  o ausencia de almacenes configurados.

READY no constituye autorización de activación ni certificación
integral del historial de inventario.

AVAILABLE representa el estado físico y no necesariamente
la disponibilidad comercial.

CUSTODY no se considera stock pendiente de asignación a almacén.

### Revisión técnica

- Revisión estática de los cinco archivos del incremento.
- CR-08-01 RESOLVED LOCAL: el runner verifica la ascendencia del
  baseline integrado de INV-V2-05, en lugar de exigir un HEAD exacto
  o una rama específica.
- Baseline certificado de esquema y migraciones:
  46df362d997b43756b34d45cddbb1f9fd752953b.
- Incorporación de tres pruebas adicionales para posiciones AVAILABLE
  con saldo cero, relaciones incompatibles producto-lote y ausencia
  de almacenes en inventarios vacíos.
- CR-08-02 RESOLVED LOCAL: se corrigió la comprobación de eliminación
  del contenedor PostgreSQL desechable mediante polling acotado
  posterior a docker stop. Se conserva la verificación de identidad
  y se exige la ausencia efectiva del contenedor.
- Revalidación posterior a CR-08-02: PostgreSQL 9/9 PASS,
  PG-10 PASS, 65/65 migraciones verificadas, barrera SQL preservada,
  cero contenedores residuales y exit code 0.
- Los contenedores preexistentes permanecieron activos.
  No se modificó código productivo ni bases persistentes.

### Evidencia local

| Quality Gate | Resultado |
| --- | --- |
| Unit tests INV-V2-06 | 31/31 PASS |
| Regresión del dominio físico | 339/339 PASS |
| Suites del dominio físico | 15/15 PASS |
| PostgreSQL Integration | 9/9 PASS |
| PG-10 Ephemeral Cleanup | PASS |
| Migraciones existentes verificadas | 65/65 PASS |
| ESLint focalizado | PASS |
| Prettier | PASS |
| Runner syntax | PASS |
| TypeScript typecheck | PASS |
| Backend build | PASS |
| SQL Activation Barrier | PASS |

Las 31 pruebas unitarias están incluidas en las 339 de regresión.
El total no duplicado es de 348 pruebas aprobadas, más PG-10.

### Seguridad y aislamiento

- PostgreSQL 16 desechable, tmpfs y puerto dinámico en loopback.
- Usuario temporal sin privilegios de superusuario.
- Identidad, nombres y checksums de migraciones verificados.
- Rechazo de escrituras dentro del diagnóstico mediante SQLSTATE 25006.
- Snapshot consistente ante una escritura concurrente confirmada.
- Preservación de cantidades, revisiones, proyecciones y efectos físicos.
- Aislamiento multiempresa comprobado sobre registros persistidos.
- Eliminación efectiva del contenedor desechable.

### Restricciones y limitaciones

- Sin modificaciones de esquema ni nuevas migraciones.
- Sin backfill ni asignación automática de existencias.
- Sin modificación de escritores operativos.
- Sin endpoint público ni registro en módulos productivos.
- Sin cambios en bases persistentes.
- Sin activación multisucursal ni despliegue productivo.
- Dispatcher legado deshabilitado.
- La barrera InventoryPosition_location_activation_check permanece vigente.
- El diagnóstico no certifica exhaustivamente el historial de efectos
  ni la integridad de Healthcare.
- El snapshot no garantiza la vigencia futura del resultado.
- El consumo de memoria para inventarios grandes requiere benchmarks.
- Cualquier exposición futura del diagnóstico requiere autorización
  explícita y un contrato de acceso multiempresa.

### Evidencia de integración y cierre técnico

- Acceptance Criteria: 10/10 LOCAL PASS.
- Revisión independiente: APPROVED WITH CHANGES.
- CR-08-01 y CR-08-02: RESOLVED.
- Candidato certificado:
  `9d185a0b4e1cbbf4951ae902d3272c8d016e85c5`.
- Merge PR #320:
  `ad6ea6f886802a9f5fa49da4a704c50b42df929a`.
- Merge y sincronización autorizados por el propietario.
- Las tres ramas remotas quedaron sincronizadas mediante fast-forward
  en el SHA integrado, con divergencia 0/0.
- Sincronización local de feat/inventory-v2 confirmada el 2026-12-12.

| Etapa | Ejecución CI | Resultado |
| --- | --- | --- |
| Candidate Push | [48887978023](https://github.com/gclp96/Zaping/actions/runs/48887978023) | 5/5 PASS |
| PR #320 | [48888234179](https://github.com/gclp96/Zaping/actions/runs/48888234179) | 5/5 PASS |
| main | [48889733622](https://github.com/gclp96/Zaping/actions/runs/48889733622) | 5/5 PASS |
| qa/integration | [48891896022](https://github.com/gclp96/Zaping/actions/runs/48891896022) | 5/5 PASS |
| feat/inventory-v2 | [48891902960](https://github.com/gclp96/Zaping/actions/runs/48891902960) | 5/5 PASS |

**Total CI: 25/25 PASS.**

**Total de pruebas locales sin duplicación: 348/348 PASS, más PG-10.**

El cierre técnico acredita la implementación e integración del
diagnóstico, no la activación del inventario por ubicación.

No se realizaron despliegues productivos, backfill, migraciones
sobre bases persistentes ni modificaciones de flags.

La barrera InventoryPosition_location_activation_check permanece vigente.

Cierre administrativo del issue #319 pendiente del registro
documental definitivo.

## INV-V2-07 — Transactional Branch Authorization (#324)

**Estado:** TECHNICALLY COMPLETE / MERGED / CI PASS.

**Milestone:** M2 — Inventory Core.

**Clasificación:** C.

**Estimación retrospectiva:** 5 SP.

**Fecha de cierre técnico:** 2026-12-14.

**Issue:** [#324](https://github.com/gclp96/Zaping/issues/324).

**PR de implementación:** [#322](https://github.com/gclp96/Zaping/pull/322).

**PR de integración:** [#323](https://github.com/gclp96/Zaping/pull/323).

### Contrato implementado

- Componente interno authorizeBranchInTransaction.
- Transacción Prisma propiedad del consumidor.
- Aislamiento PostgreSQL READ COMMITTED obligatorio.
- Identidad del actor y Company autenticadas por el consumidor.
- Política de roles seleccionada por el servidor.
- Validación del actor persistido, estado activo y rol vigente.
- Validación de acceso READ a la sucursal primaria.
- Resolución persistida de Branch, Warehouse y StorageLocation.
- Resolución de recursos limitada a la Company.
- Validación de permisos READ y OPERATE.
- OPERATE requiere canRead y canOperate.
- Deduplicación de objetivos con precedencia de OPERATE.
- Autorización de todos los objetivos solicitados.
- Sin bypass por rol ADMIN.
- Denegación uniforme HTTP 403 para recursos no autorizados.
- Decisión válida exclusivamente dentro de la transacción.

### Protocolo de concurrencia

La autorización obtiene un bloqueo FOR SHARE sobre la fila
User del actor, limitada por identidad y Company.

Los grants se consultan mediante una sentencia posterior
al bloqueo, utilizando un snapshot READ COMMITTED actualizado.

Los escritores coordinados de acceso deben modificar primero
la fila User antes de modificar los grants, como ocurre con
el CAS de branchAccessVersion.

El contrato garantiza la coordinación con dichos escritores
durante la transacción y permite autorizaciones concurrentes
compatibles sobre un mismo actor.

El consumidor debe respetar el siguiente orden:

1. Company Authority Fence, cuando corresponda.
2. Autorización transaccional y bloqueo del actor.
3. Bloqueos del dominio operativo.
4. Bloqueos Product, InventoryBatch e InventoryPosition.

El componente no verifica las precondiciones de ordenamiento
que son responsabilidad del consumidor.

Cualquier fallo de autorización debe propagarse para abortar
la transacción de negocio completa.

### Obligaciones de futuros consumidores

- Utilizar identidad autenticada y política de roles del servidor.
- No reutilizar decisiones fuera de la transacción.
- Autorizar nuevamente cada intento o retry.
- Autorizar antes de devolver resultados de replay localizado.
- Preservar el protocolo de bloqueo acordado.
- No incorporar escritores que modifiquen grants sin coordinación.

La modificación directa de grants mediante SQL no coordinado,
el reparenting de recursos y la revocación transaccional de
JWT authVersion quedan fuera del contrato.

La integración real de escritores, retries y replay localizado
requiere incrementos posteriores.

### Quality Gates

| Control | Resultado |
| --- | --- |
| Acceptance Criteria | 14/14 PASS dentro del alcance |
| Unit tests focalizados | 29/29 PASS |
| API unit tests | 3270/3270 PASS |
| API test suites | 174/174 PASS |
| PostgreSQL Integration | 13/13 PASS |
| PG-14 Ephemeral Cleanup | PASS |
| Migraciones existentes verificadas | 65/65 PASS |
| TypeScript typecheck | PASS |
| Backend build | PASS |
| ESLint | PASS |
| SQL Activation Barrier | PASS |
| Posiciones localizadas | 0 |
| CI posteriores a CR-06-FIX01 | 48/48 PASS |

Las 29 pruebas focalizadas están incluidas en las 3270
pruebas unitarias de API.

Se incorporaron 42 nuevas pruebas: 29 unitarias y 13
de integración PostgreSQL. PG-14 corresponde a limpieza
del entorno y no se contabiliza como una prueba adicional.

### PostgreSQL Integration

| Caso | Validación | Resultado |
| --- | --- | --- |
| PG-01 | Resolución persistida de recursos | PASS |
| PG-02 | Revocación secundaria de OPERATE | PASS |
| PG-03 | Coordinación de autorización y reemplazo | PASS |
| PG-04 | Lectura actualizada después de revocación | PASS |
| PG-05 | Rollback de modificación de grants | PASS |
| PG-06 | Desactivación concurrente del actor | PASS |
| PG-07 | Cambio concurrente de rol | PASS |
| PG-08 | Coexistencia de autorizaciones | PASS |
| PG-09 | Aislamiento e independencia multiempresa | PASS |
| PG-10 | Denegación de operación multiobjetivo | PASS |
| PG-11 | Rollback de efectos parciales | PASS |
| PG-12 | Nueva autorización después de revocación | PASS |
| PG-13 | Preservación de barrera SQL | PASS |
| PG-14 | Limpieza del entorno desechable | PASS |

### Revisión técnica y CI

- CR-05: compatibilidad de baseline y ascendencia Git resuelta.
- CR-06: aprovisionamiento Docker Rootless en CI resuelto.
- CR-07: endurecimiento de limpieza del contenedor.
- CR-08: evidencia reforzada de independencia multiempresa.

La ejecución inicial de CI detectó que Docker Rootful
permanecía accesible desde la VM de GitHub Actions.

CR-06-FIX01 deshabilita el servicio y socket Rootful,
verifica su inactividad y elimina el socket residual.

La corrección fue certificada sin deshabilitar AppArmor,
sin utilizar un fallback Rootful y sin debilitar los guards.

El gate utiliza PostgreSQL 16 desechable, Docker Rootless,
tmpfs, puerto dinámico loopback y credenciales temporales.

### Trazabilidad de integración

| Referencia | SHA |
| --- | --- |
| Baseline | 22b37e69deb39766a91923728e167321006d4a60 |
| Implementación | a75986f55d1812afb95093750770607b9a7e4f14 |
| CR-06-FIX01 | 30b80c124d9fdb7533f07af39e47e6fbd27c3bc4 |
| Merge PR #322 | 3500010febba2a1c04ab0a60b6da9a09577e6419 |
| Merge PR #323 | 705370154383d33192596de6361bae779ec4ac6c |

| Etapa | CI Run | Resultado |
| --- | --- | --- |
| Candidate Push | [49361824869](https://github.com/gclp96/Zaping/actions/runs/49361824869) | 6/6 PASS |
| PR #322 | [49361839238](https://github.com/gclp96/Zaping/actions/runs/49361839238) | 6/6 PASS |
| Inventory V2 post-merge | [49364172220](https://github.com/gclp96/Zaping/actions/runs/49364172220) | 6/6 PASS |
| QA Integration | [49367476467](https://github.com/gclp96/Zaping/actions/runs/49367476467) | 6/6 PASS |
| PR #323 | [49369894985](https://github.com/gclp96/Zaping/actions/runs/49369894985) | 6/6 PASS |
| Main post-merge | [49371560977](https://github.com/gclp96/Zaping/actions/runs/49371560977) | 6/6 PASS |
| Inventory V2 final sync | [49377054620](https://github.com/gclp96/Zaping/actions/runs/49377054620) | 6/6 PASS |
| QA final sync | [49377054437](https://github.com/gclp96/Zaping/actions/runs/49377054437) | 6/6 PASS |

**Total CI posterior a CR-06-FIX01: 48/48 PASS.**

Las tres ramas centrales quedaron sincronizadas en
705370154383d33192596de6361bae779ec4ac6c.

### Restricciones y estado de activación

- Sin cambios de esquema ni nuevas migraciones.
- Sin cambios de dependencias o lockfiles.
- Sin modificación de escritores productivos.
- Sin endpoints públicos nuevos.
- Sin cambios de flags.
- Sin modificaciones de bases persistentes.
- Sin backfill ni redistribución de stock.
- Sin despliegue productivo.
- Sin activación de inventario localizado.
- Dispatcher legado permanece deshabilitado.
- Barrera InventoryPosition_location_activation_check vigente.

El cierre técnico acredita la infraestructura de autorización
transaccional y su protocolo de concurrencia, no la habilitación
operativa de Advanced Inventory V2.

El cierre administrativo del issue #324 queda sujeto a la
integración y certificación del registro documental.


## INV-V2-08 — Location-Aware Purchase Receipts (#326)

**Fecha del candidato:** 2026-12-14.

**Milestone:** M2 — Inventory Core.

**Estado:** IMPLEMENTED / LOCAL VALIDATION / CI PENDING.

**Clasificación:** C.

**Estimación:** 8 SP.

**Baseline:** a9b2f73a70632b594f5b8e0f675de3f6ee85764b.

### Alcance implementado

- Un destino por recepción: Warehouse y StorageLocation opcional.
- Sucursal derivada del almacén, sin duplicar branchId.
- Recepciones QUANTITY con lote, sin lote y caducidad.
- Recepciones parciales independientes por almacén.
- Conservación de recepciones históricas sin destino.
- Rechazo de tracking incompatible en operaciones localizadas.
- Reutilización del motor físico y proyecciones existentes.

### Persistencia

Migración aditiva:

20261214000100_add_purchase_receipt_location.

PurchaseReceipt incorpora warehouseId y storageLocationId
nullable, sin defaults ni backfill.

Las relaciones compuestas preservan Company y Warehouse.
La restricción CHECK impide StorageLocation sin Warehouse.

La identidad del destino es inmutable después del INSERT.

Se conservaron las 65 migraciones históricas y se verificó
la instalación de las 66 migraciones en PostgreSQL desechable.

### Autorización y protocolo transaccional

Se reutiliza authorizeBranchInTransaction de INV-V2-07.

Los roles ADMIN, MANAGER y WAREHOUSE requieren OPERATE
sobre los recursos correspondientes, sin bypass ADMIN.

El orden de adquisición es:

1. Company Authority Fence.
2. Actor y autorización transaccional.
3. Replay y claim de idempotencia.
4. Purchase.
5. Product, InventoryBatch e InventoryPosition.

El destino persistido se verifica durante el replay.
La recuperación concurrente requiere una nueva transacción
y autorización vigente.

La ruta pública legacy no devuelve recepciones localizadas.

### Motor físico localizado

El crédito especializado de PurchaseReceipt reconstruye
su autorización desde la evidencia persistida dentro de
la transacción de origen.

El permiso se vincula a la transacción, Company, actor,
destino e identidad del crédito.

Se incorporan operaciones de repositorio específicas para
crear e incrementar posiciones localizadas.

El motor genérico no adquiere autorización para escribir
posiciones localizadas.

Recepción, claim, efecto físico, posiciones, movimientos,
proyecciones y estado de compra conservan atomicidad.

El hash histórico V1 se conserva. La intención localizada
utiliza una representación versionada del destino.

### Frontend

El selector de destino se comparte entre:

- Listado de Compras.
- Detalle de compra.
- Flujo de Recepciones.

La capacidad localizada proviene del servidor.

El backend devuelve enabled=false y un catálogo vacío.
El frontend permanece fail-closed ante una capacidad
ausente, inválida o deshabilitada.

Las pruebas con capacidad habilitada utilizan fixtures,
no constituyen una activación operativa.

El contexto global de sucursal no concede permisos.

### Evidencia local acumulada

| Control | Resultado |
| --- | --- |
| API focalizada, pruebas distintas | 80 PASS |
| Web focalizada, pruebas distintas | 61 PASS |
| PostgreSQL localizado, ejecución inicial | 12/12 PASS |
| Total de pruebas distintas | 153 PASS |
| Migraciones aisladas | 66/66 PASS |
| Typecheck API productivo | PASS |
| Typecheck API focalizado | PASS |
| Typecheck Web | PASS |
| ESLint focalizado | PASS |
| Whitespace | PASS |
| Limpieza del entorno PostgreSQL | PASS |
| CI del candidato final | PENDING |

La evidencia es acumulada durante la implementación.
Las ejecuciones repetidas no se contabilizan nuevamente.

Se añadieron 35 pruebas: 10 API, 13 Web y 12 PostgreSQL.
El resto corresponde a regresión focalizada existente.

### PostgreSQL Integration

| Caso | Validación | Resultado inicial |
| --- | --- | --- |
| PG-01 | Barrera activa y rollback | PASS |
| PG-02 | Crédito sin lote e incremento CAS | PASS |
| PG-03 | Lote, ubicación e inmutabilidad | PASS |
| PG-04 | Parciales en almacenes separados | PASS |
| PG-05 | Replay y cambio de destino | PASS |
| PG-06 | Revocación de OPERATE | PASS |
| PG-07 | Ubicación de otro almacén | PASS |
| PG-08 | Aislamiento multiempresa | PASS |
| PG-09 | Solicitudes concurrentes | PASS |
| PG-10 | Rollback posterior al historial | PASS |
| PG-11 | Rechazo de ASSET localizado | PASS |
| PG-12 | Rechazo de crédito genérico localizado | PASS |

La ejecución utilizó Docker Rootless, PostgreSQL 16,
tmpfs, puerto dinámico loopback y credenciales temporales.

La barrera SQL fue retirada exclusivamente durante
la fase B del contenedor desechable.

El contenedor y su directorio temporal fueron eliminados.

La autoridad PHYSICAL fue fijada por el fixture con
fence real. No se certifica un cutover operativo completo.

### Correcciones y compatibilidad CI

- CR-01: tipo discriminado de PositionKey.
- CR-02: referencia al documento de proveedor normalizado.
- CR-03: integración del modal compartido.
- CR-04: tipado del matcher de Jest.
- CR-05: eliminación de aserción de tipo innecesaria.

Se reforzó la autorización del destino persistido
antes de resolver conflictos de idempotencia.

Se incorporaron dos pruebas unitarias nuevas de replay
por la ruta legacy; ambas aprobadas.

Los escenarios PG-01 y PG-06 fueron ampliados después
de la ejecución inicial. La certificación de esas
variantes queda pendiente del CI del candidato final.

La prueba concurrente acredita un único crédito persistido;
no fuerza independientemente cada rama de recuperación P2002.

El runner de INV-V2-07 conserva sus 13 escenarios y
adopta el conjunto de 66 migraciones.

El ensayo histórico pre-S1 utiliza el cliente histórico
para el replay de recepción sobre su esquema original.
El cliente actual se verifica sobre el esquema completo.

Se incorpora el runner de INV-V2-08 al workflow de CI.

### Restricciones de activación

- Barrera InventoryPosition_location_activation_check vigente.
- Sin activación pública del escritor localizado.
- Sin cambios sobre bases persistentes.
- Sin backfill ni distribución de stock histórico.
- Sin despliegue productivo.
- Sin cambios de dependencias ni lockfiles.
- Dispatcher legado permanece deshabilitado.

La integración del incremento no autoriza su activación.

La publicación del PR, CI del candidato, revisión humana
y aprobación de merge constituyen gates pendientes.

Los consumidores de inventario, lecturas indirectas,
salidas y transición de stock requieren los siguientes
incrementos antes de habilitar inventario localizado.

## INV-V2-09 — Location-Aware Inventory Outbound (#328)

### Estado del incremento

- Fecha del candidato: 2026-12-15.
- Milestone: M2.
- Prioridad: P0.
- Clasificacion: C.
- Estimacion preliminar: 8 SP.
- Estado: IMPLEMENTED / LOCAL CERTIFICATION PASS.
- PR y CI remoto: PENDING.
- Merge y activacion operativa: NOT AUTHORIZED.

Baseline de implementacion:

`19f6f0fa2b3769313c7ce33668003e63cb51a6c3`

### Contrato implementado

Se incorporan salidas definitivas localizadas mediante:

- Confirmacion interna de ventas.
- Conversion interna de cotizaciones.
- Salidas manuales con motivo obligatorio.

Cada operacion requiere un almacen explicito y fuentes
fisicas identificadas por posicion, cantidad y revision.

Se permite distribuir una operacion entre varios lotes
y ubicaciones del mismo almacen.

No se permite mezclar inventario legacy y localizado,
seleccionar automaticamente otro almacen ni aplicar
fallback silencioso.

No se incorporan transferencias, FEFO automatico,
devoluciones, ajustes localizados de conteo ni activos.

### Seguridad y persistencia

- Aislamiento multiempresa.
- RBAC y autorizacion transaccional por sucursal.
- Permiso OPERATE obligatorio, incluso para ADMIN.
- Revalidacion de autorizacion en replay.
- Seleccion explicita y compare-and-swap de revision.
- Rechazo de stock insuficiente y revisiones obsoletas.
- Hash localizado V2 separado del contrato legacy V1.
- Evidencia persistida mediante PhysicalEffect y Lines.
- Identidad manual vinculada al claim de idempotencia.
- Proyecciones de Product e InventoryBatch atomicas.
- Historial compatible con InventoryMovement.
- Sin nuevas migraciones ni cambios de schema.

Orden de coordinacion:

1. Company Authority Fence.
2. Actor y autorizacion transaccional.
3. Root, claim de idempotencia o folio.
4. Product.
5. InventoryBatch.
6. InventoryPosition.

El replay utiliza cantidades y revisiones originales
de las lineas del efecto, no la revision actual.

Los escritores soportados conservan las dimensiones
de identidad de las posiciones fisicas.

### Preparacion frontend

Se incorpora un selector compartido de existencias
con validacion de almacen, posicion, lote, cantidad
y revision.

El selector se integra en Inventario, Ventas
y Cotizaciones.

La capacidad permanece deshabilitada por defecto.
No se exponen nuevos endpoints de mutacion ni se
utilizan existencias ficticias en las pantallas.

Las consultas autorizadas y la visualizacion integral
se desarrollaran en INV-V2-10.

### Evidencia de certificacion local

| Control | Resultado |
| --- | --- |
| API focalizada | 56/56 PASS |
| Web nuevas pruebas | 24/24 PASS |
| Web regresiones | 77/77 PASS |
| PostgreSQL real | 12/12 PASS |
| Total distinto acumulado | 169/169 PASS |
| Nuevas pruebas | 92 |
| Migraciones verificadas | 66/66 PASS |
| Migraciones nuevas | 0 |
| Typecheck API | PASS |
| Typecheck Web | PASS |
| ESLint focalizado | PASS |
| E2E compilation preflight | PASS |
| Whitespace | PASS |
| Limpieza PostgreSQL | PASS |
| CI remoto | PENDING |

Las ejecuciones repetidas no se contabilizan nuevamente.

### PostgreSQL Integration

| Caso | Validacion | Resultado |
| --- | --- | --- |
| PG-01 | Barrera SQL activa | PASS |
| PG-02 | Salida manual localizada | PASS |
| PG-03 | Venta multilote | PASS |
| PG-04 | Conversion de cotizacion y replay | PASS |
| PG-05 | Replay con revisiones historicas | PASS |
| PG-06 | Stock insuficiente y rollback | PASS |
| PG-07 | Revision obsoleta y rollback | PASS |
| PG-08 | Concurrencia fisica real | PASS |
| PG-09 | Idempotencia concurrente | PASS |
| PG-10 | Rollback posterior al historial | PASS |
| PG-11 | Aislamiento y revocacion | PASS |
| PG-12 | Compatibilidad legacy V1 y V2 | PASS |

Runner independiente:

`app/api/test/helpers/localized-outbound-postgres-runner.cjs`

Suite:

`app/api/test/localized-outbound.postgres.e2e-spec.ts`

Se utilizaron Docker rootless, PostgreSQL 16,
credenciales temporales, tmpfs y puerto loopback
dinamico.

Las 66 migraciones fueron verificadas mediante
nombres y checksums.

La barrera se retiro exclusivamente en el contenedor
desechable. El contenedor y el directorio temporal
fueron eliminados al finalizar.

Las pruebas de concurrencia verificaron bloqueo real
mediante pg_blocking_pids().

PG-07 y PG-10 requirieron correcciones de aserciones.
La ejecucion final aprobo 12/12 sin modificaciones
del codigo productivo por esas correcciones.

### Riesgos residuales y limites de certificacion

- La inmutabilidad general de identidad e historial
  depende parcialmente de las rutas soportadas.
- Almacen y ubicacion cuentan con guarda SQL explicita.
- El endurecimiento adicional de persistencia requiere
  evaluacion previa a la activacion operativa.
- El selector de autoridad se fija en el fixture;
  no se certifica un cutover operativo completo.
- La evidencia de concurrencia no demuestra todas
  las posibles intercalaciones transaccionales.
- La preparacion frontend no constituye una prueba
  integral de operacion publica localizada.
- CI y revision del candidato permanecen pendientes.

### Restricciones operativas

- InventoryPosition_location_activation_check vigente.
- Sin activacion publica.
- Sin cambios sobre bases persistentes.
- Sin backfill ni distribucion de stock historico.
- Sin cambios de dependencias.
- Sin merge ni sincronizacion de ramas centrales.
- Dispatcher legado deshabilitado.

### Siguiente incremento

INV-V2-10 — Location-Aware Inventory Read Models
y Frontend Preview Milestone.

El objetivo es incorporar consultas reales autorizadas
y visualizacion de inventario por sucursal, almacen,
ubicacion, producto, lote, caducidad e historial.

INV-V2-11 y INV-V2-12 permanecen como gates posteriores
de migracion historica y activacion.
