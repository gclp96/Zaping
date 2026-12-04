# Política de ramas, agentes y estabilización — Zaping

**Estado:** propuesta operativa para revisión en `qa/integration`, no aplicada a `main` todavía.
**Inicio de congelamiento:** 2026-11-06.
**Alcance:** repositorio `gclp96/zaping`.

## 1. Objetivo

Reducir el trabajo pendiente de integración y asegurar un ERP estable antes de retomar nuevas funcionalidades o activar módulos en el piloto comercial. Durante el congelamiento, **no se integran funcionalidades nuevas**.

## 2. Únicas ramas remotas autorizadas al finalizar la transición

- `main`: fuente de verdad, estable. No commits directos, no force-push, no eliminación. Los cambios llegan solo después de CI, QA y aprobación.
- `qa/integration`: rama compartida de implementación de correcciones, consolidación y QA. El operador aplica cambios revisados **secuencialmente**. No es producción.

**Prohibido:** crear o publicar ramas remotas `feat/*`, `fix/*`, `codex/*`, `test/*`, `docs/*` o PR apilados durante la política. Mientras se auditan los PR heredados, sus ramas son exclusivamente **legado de solo lectura**, no autorización para nuevos trabajos.

No deben existir varias personas o agentes modificando simultáneamente `qa/integration`. Si se necesitan trabajos aislados, usar carpetas temporales con **worktrees detached HEAD** y parches locales revisados; no crear ramas remotas ni PR. No aplicar parches a la rama compartida sin verificar estado limpio, base actual y pruebas apropiadas.

## 3. Congelamiento funcional temporal

Se permiten solamente:

1. Auditoría y trazabilidad de PR históricos.
2. Recuperación selectiva de correcciones necesarias y ya validadas.
3. Corrección de bugs actuales, regresiones, seguridad y fallos de CI.
4. Limpieza de ramas/PR con evidencia de preservación o sustitución.
5. QA, documentación de estabilidad y cambio de reglas de gobernanza.

No se permiten nuevos endpoints/features, integraciones fiscales, cambios de alcance del producto, activación de flags, despliegues ni migraciones productivas por iniciativa de agentes. Excepciones de seguridad críticas exigen aprobación humana explícita y conservar el mismo flujo de dos ramas.

Las funciones inactivas o experimentales de R2, antivirus, firma, promoción y Healthcare mantienen su estado **OFF / no liberado**; una CI verde o PR `mergeable` no significa seguridad ni aceptación funcional.

## 4. Reglas obligatorias para agentes

- Modo predeterminado: **solo lectura** para clasificación, evaluación y propuestas.
- No ejecutar el dispatcher heredado `scripts/agents/run-task.mjs --execute` durante el congelamiento; crea `codex/agent-issue-N` y contradice esta política. El verificador heredado también está acoplado a esas ramas; reemplazar ambos con pruebas antes de reactivar agentes.
- No crear ramas, PR, commits, push, merges, rebases, tags, migraciones, cambios de CI ni cierres/borrados sin tarea y autorización explícitas.
- Para cualquier corrección autorizada: alcance mínimo, diff, evidencia QA en SHA exacto, revisión de impacto multiempresa/JWT/RBAC/transacciones y estado final. Los resultados no ejecutados se etiquetan `NOT_RUN`, nunca `PASS`.
- Un agente puede proponer un parche local. Un **único integrador humano/controlado** lo incorpora a `qa/integration` tras revisar colisiones y validar.
- Si hay incertidumbre relevante sobre integridad, seguridad, procedencia o regresiones, detener integración y registrar bloqueo.

## 5. Política de PR

- Durante limpieza: **ningún PR nuevo de funcionalidad**.
- Después de la limpieza: como máximo **un PR de promoción** `qa/integration → main`, solo cuando el lote de estabilización esté listo. No se abren PR por agente ni por subtarea.
- Todo PR heredado debe clasificarse: `MERGE_REWORK`, `SUPERSEDED`, `DEFERRED`, `NEEDS_REVIEW` o `BLOCKED`.
- Antes de cerrar un PR heredado: verificar si su contenido está incorporado, es redundante, se preservó en otra línea o debe convertirse en issue. Escribir justificación, fuente reemplazante y riesgos. **Cerrar no implica fusionar.**
- No borrar la rama asociada hasta verificar que no contiene trabajo único necesario y que no bloquea PRs dependientes. Dejar evidencia de SHA y vinculación histórica.
- Nunca ejecutar `git reset --hard`, `push --force`, `docker volume rm`, `docker system prune --volumes`, ni migraciones/destrucción de DB como parte de esta limpieza.

## 6. Gates para promover a main

1. Diff y dependencias del lote revisadas, sin nuevas funcionalidades.
2. `qa/integration` sincronizada y sin conflictos con `main`.
3. CI del HEAD candidato: API, Web, Agents y Historical upgrade, incluyendo pruebas PostgreSQL aisladas exigidas por el alcance.
4. Regresión manual de flujos centrales: Auth/RBAC/tenant, Compras, Recepciones, Inventario, Cotizaciones, Ventas y roles. Los módulos/flags fuera del piloto se verifican **apagados**.
5. Revisión de migraciones, seguridad, datos sensibles, R2, archivos y auditoría según riesgo.
6. Actualización documental y registro de qué está realmente habilitado; sin afirmaciones no verificadas.
7. Aprobación humana explícita de promoción. No auto-merge.

## 7. Finalización de la estabilización

Se declara concluida únicamente con evidencia:
- 47 PR heredados resueltos individualmente (fusionado si aprobado, cerrado como sustituido, o trabajo registrado fuera de PR abierto); cero PR de funcionalidad pendientes en cola.
- Solo `main` y `qa/integration` como ramas remotas activas, tras proteger trabajo valioso y eliminar ramas legadas de manera controlada.
- `main` y `qa/integration` con CI aprobada en SHAs identificados y regresión funcional mínima registrada.
- Dispatcher y verificador de agentes compatibles con política de dos ramas, con pruebas que impidan recrear ramas/PR por issue.
- Protecciones de GitHub verificadas (rulesets, checks requeridos, revisión para `main`, evitar force-push y borrado) o limitación documentada si plan/permisos no lo permiten.

Esta política se prepara en QA; **no es un mecanismo de bloqueo efectivo sobre `main` hasta aplicar controles y actualizaciones allí**.

---

## 8. Excepciones controladas de desarrollo

### EX-001 - HC-01A.2C

- Fecha de autorizacion: 2026-11-27.
- Estado: MERGED / ADMINISTRATIVE CLOSEOUT PENDING.
- Autorizado por: responsable del proyecto Zaping.
- Ticket: HC-01A.2C.
- Alcance: integracion frontend del hospital preferido.
- Dependencia: HC-01A.2B, PR #304.
- Commit base: 5c310a8.
- Rama autorizada: feat/hc-01a2c-preferred-hospital-ui.

Condiciones:

- Se autoriza exclusivamente una rama y un PR para este ticket.
- No se autorizan escrituras directas en main.
- El dispatcher automatizado permanece deshabilitado.
- No se autorizan migraciones ni cambios de backend.
- Se requieren pruebas, QA, code review y CI.
- El merge requiere aprobacion humana explicita.
- No se autoriza la activacion de feature flags ni despliegues.
- La excepcion termina al cerrar o cancelar el ticket.
- El congelamiento general permanece vigente.

Esta excepcion no modifica las restricciones generales
de estabilizacion para otros tickets.

#### EX-001 — Final integration record (2026-12-02)

- Technical delivery: MERGED — PR #305.
- Merge commit: `d7aaceaa483326d1fa3b952e0f677e366f6f2d9e`.
- Final PR CI and post-merge CI: PASS.
- Explicit human merge authorization documented.
- No additional development is authorized under EX-001.
- Administrative closure remains pending final documentation approval and integration.
- Outstanding security and QA findings remain independently tracked.
- Production deployment remains blocked.
- General stabilization freeze remains active.

This closeout does not authorize new branches, features, deployments, migrations, feature flag activation or remote history rewriting.

## Stabilization checkpoint (2026-12-04)

- Review worktree: detached at `d7aaceaa483326d1fa3b952e0f677e366f6f2d9e`.
- STAB-01/02: QA history backup verified and isolated review worktree established.
- STAB-03: local administrative closeout prepared; integration pending.
- STAB-04: PUR-ACTIVE-01 LOCAL INTEGRATION PASS (16/16 PostgreSQL).
- STAB-05: dependency remediation LOCAL QA PASS; API/Web audits report zero
  known vulnerabilities, including production-only audits; QA-INV-001 41/41.
- Local regression evidence: 3179 API + 1305 Web + 41 Inventory E2E + 16 Purchase
  E2E = 4541 passed tests across the selected final runs; not a single CI run.
- CI on the exact future integration SHA, Linux/container build evidence,
  STAB-07 reconciliation and STAB-08 gate remain pending.
- No branch promotion, remote history rewrite, deployment, persistent database
  migration or feature flag activation is authorized by this checkpoint.

### STAB-06 local mitigation checkpoint (2026-12-04)

- QA-ENV-003: LOCAL MITIGATION PASS / MONITORING, not root-cause closure.
- Local Web regression: two consecutive 1305/1305 PASS runs with two workers;
  457.16 s and 445.64 s versus sequential 913.04 s. Four workers and default
  parallelism remain unvalidated due to constrained local memory.
- Use `npm run test:local` for ordinary local Web regression and
  `npm run test:sequential` for diagnostic isolation. Both aliases accept their
  CLI arguments (help exit 0); original `npm test` and CI remain unchanged.
- STAB-06 local mitigation documented; CI and investigation on recurrence
  remain pending. No change to general freeze or production deployment block.
- STAB-07 requires a separately reviewed and explicitly authorized procedure;
  this checkpoint does not authorize branch creation, merge, reset, rebase,
  force push, history rewriting or deletion.


### STAB-07 reconciliation rehearsal record (2026-12-04)

Status: LOCAL REHEARSAL PASS / REMOTE INTEGRATION PENDING.

- Canonical main: d7aaceaa483326d1fa3b952e0f677e366f6f2d9e.
- Historical QA: f1382d082cf81ee3251cbd966467908b0c7b97e3.
- Common ancestor: c6ffc331c5e776e04f78e68aa2025aa362a8fa92.
- Divergence before reconciliation: 512 main-only / 17 QA-only commits.
- Approved strategy: history reconciliation using merge -s ours.
- Local stabilization rehearsal: 910a41fc4396f46786ff3e64609254ead04a2f29.
- Local reconciliation rehearsal: 677a9582381c5b36df97bc16234203d92d05e319.
- Preserved tree: 177b2a7884206b711703fe52a237a835c767a525.
- Main and QA ancestry verified; tree equality and fast-forward eligibility PASS.
- Historical QA bundle and 15-file stabilization backup restoration verified.

#### Historical QA commit disposition

| Commit | Scope | Disposition |
| --- | --- | --- |
| 4392950 | Attachment owner contract | DEFERRED |
| e188d0a | Secure R2 documentation | SUPERSEDED; review residual requirements |
| 7761858 | Isolated ClamAV laboratory | DEFERRED |
| 9ac922c | ClamAV QA trigger | DEFERRED; do not replay trigger |
| e238e8b | ClamAV readiness and freshness | DEFERRED |
| 78cab91 | FreshClam laboratory | DEFERRED |
| 521bbef | FreshClam QA trigger | DEFERRED; do not replay trigger |
| e2e488b | Verified quarantine read | DEFERRED |
| b9bf831 | R2 and ClamAV wiring | DEFERRED |
| c593386 | Live R2 ClamAV E2E | DEFERRED |
| b6ddc38 | R2 receipt attachments | DEFERRED; direct recovery blocked |
| 6892982 | Next.js security correction | RECONSTRUCTED / LOCAL QA PASS |
| 491788e | Active purchase catalog validation | RECONSTRUCTED / LOCAL QA PASS |
| 9d82e0d | CRM proposal | DOCUMENTATION REWORK REQUIRED |
| f462251 | CRM roadmap | DOCUMENTATION REWORK REQUIRED |
| 46d1843 | CRM project board | DOCUMENTATION REWORK REQUIRED |
| f1382d0 | Customers CRM evolution | DOCUMENTATION REWORK REQUIRED |

History preservation does not constitute functional delivery.

Deferred Zaping Files work must be reassessed against current ADR-016,
security requirements and the ISSUE-284 migration lineage.

CRM decisions require explicit reconciliation with the current Customers
and Healthcare contracts. Do not discard these product requirements
or automatically cherry-pick obsolete documentation.

#### CR-STAB-001

The purchase PostgreSQL runner now requires the reviewed base commit
to be an ancestor of HEAD instead of requiring an exact HEAD and
detached state.

- Database isolation and migration guards preserved.
- PostgreSQL acceptance: 16/16 PASS; 62 migrations; cleanup PASS.
- Syntax and formatting checks: PASS.
- Validation from a normal branch and descendant commit remains pending.
- Future migration changes require review of the migration guard.

The rehearsal predates CR-STAB-001 and is evidence only, not a release
candidate. Updated backup, final candidate review, GitHub protection
checks, explicit remote integration authorization and CI remain mandatory.

No remote branch operation, force push, deployment or persistent
database migration is authorized by this record.


### STAB-07 official integration checkpoint (2026-12-04)

#### EX-002 - CLOSED

- Publication and merge explicitly authorized by the project owner.
- Stabilization PR #306 merged through protected main.
- Reviewed candidate: e7199a92db4604cce2408bd14f4b2969db361508.
- Official main: bc093073f6dbca9068cc2de374e279c4433c1efb.
- Preserved tree: 0e3df5d4b00a9b86f13bcd25721555f84a63c11c.
- Candidate publication CI: 47394223859, PASS.
- Pull request CI: 47394246578, PASS.
- Post-merge CI: 47396404603, PASS.
- All four required checks passed.
- CR-STAB-001: CLOSED; normal branch and descendant commit
  PostgreSQL acceptance 16/16 PASS, cleanup PASS, exit code 0.
- QA-ENV-003 remains MITIGATED / MONITORING.

#### EX-003 - APPROVED / LOCAL RECONCILIATION PASS

- Authorization date: 2026-12-04.
- Scope: historical QA ancestry reconciliation and documentation.
- Canonical base: bc093073f6dbca9068cc2de374e279c4433c1efb.
- Historical QA: f1382d082cf81ee3251cbd966467908b0c7b97e3.
- Local ours merge: fa84691c1f31ae1569dfb4c0f60c6c30450dd0c0.
- Both parent identities verified.
- Exact tree equality with canonical main: PASS.
- Main and historical QA ancestry: PASS.
- QA fast-forward eligibility: PASS.
- Functional changes: none.

The 17 historical commit dispositions remain binding.
History reconciliation is not functional delivery.

Publication and PR creation are authorized. Remote merge and
QA synchronization require separate owner authorization.

No production deployment, force push, branch deletion, persistent
database migration or protection bypass is authorized.


## STAB-08 final stabilization closeout (2026-12-04)

### Accepted technical baseline

- Baseline: cd71163fefd48a6602cfdcab5e2b898319d27925.
- Baseline tree: a073eddc0e63be71ced7afcfbc17ee76b9af531a.
- Main and qa/integration synchronized.
- Branch divergence: 0 / 0.
- Historical QA ancestry preserved.
- Stabilization PR #306: MERGED.
- Historical reconciliation PR #307: MERGED.
- Main CI 47402520091: 4/4 PASS.
- QA CI 47405296646: 4/4 PASS.
- Local selected regression: 4541 passed tests.
- Historical backups and initial restoration verified.

### Exception closeout

| Exception | Disposition |
| --- | --- |
| EX-001 | Technical delivery complete; administrative closure recorded |
| EX-002 | CLOSED |
| EX-003 | CLOSED; historical reconciliation integrated |
| EX-004 | CLOSED; QA fast-forward verified |
| EX-005 | APPROVED; final documentation integration pending |

EX-005 authorizes only the final documentation branch and PR.
Merge and subsequent QA synchronization require explicit approval.

### Owner-approved amendment to stabilization exit criteria

The project owner accepts technical stabilization closure with
explicit residual governance and pilot-readiness obligations.

This amendment supersedes the requirement to resolve every residual
governance item before ending the temporary functional freeze.

Unresolved criteria are transferred to tracked follow-up work,
not marked as completed:

- Historical branch inventory and safe cleanup.
- Open draft PRs #287 and #292.
- Agent dispatcher and verifier redesign.
- Full manual pilot regression and active QA environment validation.

Historical checkpoint statuses remain preserved as evidence.
This record governs the closeout decision.

### Controlled development resumption

The temporary functional freeze remains active until:

1. The final documentation PR is reviewed and merged.
2. All four required CI checks pass on the merged SHA.
3. QA is synchronized through an authorized fast-forward.
4. QA CI passes and branch divergence is zero.
5. The project owner explicitly approves development resumption.

The final approval may be recorded in the closing PR conversation.

After these gates:

- Main remains protected and is the canonical source of truth.
- QA remains a controlled integration environment.
- New development requires an explicitly approved ticket and scope.
- Temporary branches and PRs require explicit authorization.
- Historical branches remain read-only pending safe cleanup.
- Human review, CI and scoped QA remain mandatory.
- The legacy automated dispatcher remains disabled.
- No direct main commits, force pushes or uncontrolled branch deletion.
- No production deployment or feature flag activation is authorized
  by stabilization closure.

### Release boundary

Repository stabilization is not production certification.

Active QA database validation, pilot acceptance, infrastructure
security, Healthcare production timeout policy and feature readiness
remain independent release gates.

Deferred historical work is not delivered functionality.
