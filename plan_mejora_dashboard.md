# Plan de Mejora UX y Orientación Comercial — Dashboard y Control de Pisteros (GasNova)

- **Fecha:** 2026-12-20
- **Versión evaluada:** `1.5.0`
- **Alcance:** Dashboard POS (`PosDashboardView.tsx`), permisos y experiencia de pisteros/cajeros (`Operator`), modales de despacho/cobro/relevo (`PreAuthDialog.tsx`, `QuickSwitchModal.tsx`, `NozzleTransactionsModal.tsx`, `FiscalCheckoutModal.tsx`), y alineación comercial para estaciones de servicio en **Costa Rica** y **Perú**.

> **Protocolo de trabajo multi-IA**
>
> Este documento está dividido en secciones independientes por herramienta (`anti-gravity` y `copilot`). Cada IA debe escribir **únicamente** dentro de su bloque marcado (`<!-- AI: anti-gravity -->` o `<!-- AI: copilot -->`) sin modificar ni borrar hallazgos de la otra. Una vez completados ambos análisis, se llenará la sección **Consolidado (Antigravity + Copilot)**.

---

<!-- AI: anti-gravity -->
## Análisis independiente — Antigravity

### 1. Veredicto ejecutivo — ¿Estamos alineados o fuera de lugar?

**Calificación global: 6.5 / 10 — Base arquitectónica bien encaminada, pero aún no lista para despliegue comercial masivo sin endurecimiento y pulido operativo.**

GasNova **NO está fuera de lugar** en su modelo general: el enfoque de consola POS en vivo por cara (`PosDashboardView.tsx`), la separación por estados visuales de manguera, el cambio rápido por PIN y la integración fiscal directa CR/PE (`FacturacionOrba`) coinciden con la forma en que trabajan estaciones de servicio reales (referentes: **Gilbarco Passport**, **Verifone Commander**, **Wayne Fusion / NAMOS** y POS regionales LATAM).

Sin embargo, la auditoría del código actual revela **4 frentes que hoy nos alejan de un producto comercial maduro**:

1. **Seguridad y control interno para pisteros (P0):** el rol `Operator` tiene acceso al Simulador PTS-2, el cambio rápido por PIN expone la clave en texto plano y no renueva el token Bearer del usuario relevado, y hay restos de datos/botones de demo en pantallas operativas.
2. **Fricción en hora pico (P1):** faltan acciones contextuales críticas por cara (`Autorizar` cuando la manguera está levantada y `Detener cara` individual cuando despacha), no hay vista global de todas las ventas pendientes de la estación, y coexisten flujos de cobro duplicados/legado.
3. **Ergonomía táctil y localización comercial (P1–P2):** `PreAuthDialog.tsx` mantiene símbolo `$` y montos quemados (`10/20/45/60`), varias etiquetas operativas miden `9–10px` (poco viables en tablet bajo luz solar), falta calculadora de vuelto en efectivo y botón de reimpresión rápida del último comprobante.
4. **Orientación multi-pistero / isla (P3):** aún no existe filtrado por islas asignadas al pistero / tag RFID, ni atajos de teclado para caja ni alertas sonoras configurables.

---

### 2. Comparativa con el estándar comercial (CR y PE)

| # | Dimensión | GasNova hoy | Estándar comercial (Passport / Commander / Fusion / POS LATAM) | Brecha |
|---|---|---|---|---|
| 1 | **Vista principal de surtidores** | Grilla de caras con color por estado, pulso en despacho y contador de pendientes (`PosDashboardView.tsx`). | Grilla visual de estado inmediato con iconos de manguera y vista compacta para estaciones de 6–24 caras. | Baja — buena base; falta mostrar qué manguera específica está activa y precios de todos los combustibles. |
| 2 | **Control por cara en vivo** | Solo botón `Prepago` en `Idle`, `Bloquear/Desbloquear` y `Parada Emerg. Total` en el header. | Botón grande **Autorizar** en manguera levantada (`Ready`) y **Detener** individual por cara sin afectar toda la pista. | Alta — en hora pico obliga a usar parada total o abrir flujos extra. |
| 3 | **Cola de ventas pendientes** | Columna derecha muestra únicamente pendientes de la cara seleccionada (`sales`). | Vista combinada **"Todas las pendientes (N)"** con antigüedad en minutos y alerta visual de posible fuga (*drive-off*). | Alta — el cajero puede pasar por alto una venta pendiente en otra cara. |
| 4 | **Permisos del pistero (`Operator`)** | Tiene `dashboard.view`, `pump.preauth`, `pump.emergency_stop` **y `simulator.access`**. Además ve `Ver Contadores`. | Modo kiosco mínimo: solo operar sus caras y cobrar/emitir tiquete; cero acceso a simuladores, comandos crudos ni totalizadores. | Crítica (P0) — riesgo operativo y de control interno. |
| 5 | **Cambio rápido de operador** | `QuickSwitchModal.tsx` verifica PIN pero muestra `Demo: Clave para ...` y no actualiza el token Bearer (`setAuthSession`). | Relevo limpio con PIN/RFID que **cambia inmediatamente la sesión criptográfica** para que la auditoría quede bajo el operador real. | Crítica (P0) — trazabilidad rota y fuga de credenciales en pantalla. |
| 6 | **Prepago localizado** | `PreAuthDialog.tsx` usa `$` fijo, presets `10/20/45/60` y `fuelType.split(" ")[0]`. | Moneda y presets reales por país (CR: `₡5,000 / ₡10,000 / ₡20,000 / ₡30,000`; PE: `S/ 20 / S/ 50 / S/ 100 / S/ 150`) y nombres comerciales. | Alta — confunde al pistero y genera errores de autorización. |
| 7 | **Cobro rápido y vuelto** | `FiscalCheckoutModal.tsx` ofrece emisión en 1 clic (Tiquete/Boleta rápida), excelente avance. | Además del 1 clic: botones táctiles directos de medio de pago, **calculadora de vuelto** en efectivo y botón **Reimprimir último**. | Media — mejora clave de velocidad en caja. |
| 8 | **Flujos duplicados / legado** | Coexisten columna derecha, modal `Ver` (`summaryId`) y `NozzleTransactionsModal.tsx` con datos demo. | Un único flujo de cobro y un único flujo de inspección por cara; cero caminos paralelos inconsistentes. | Alta — genera deuda técnica y errores de facturación si se usa el modal legado. |
| 9 | **Ergonomía táctil / pista vs. cabina** | Tema oscuro único, tipografías de `9–10px`, checkboxes pequeños, header de 11 tabs (`Header.tsx`). | Botones ≥ `48px`, tipografía ≥ `12–13px`, modo kiosco sin barra de navegación para pisteros y tema claro/alto contraste para tablets en isla. | Media-Alta — muy relevante en operación con guantes o bajo sol. |
| 10 | **Visibilidad de salud operativa y fiscal** | Banners grandes arriba cuando falla API/conciliación/precios; sin chip permanente de cola offline Orba. | Indicadores compactos fijos en cabecera: enlace PTS-2, modo de operación (`Postpago`/`Autoservicio`), estado Orba y conteo de contingencia offline. | Media — da confianza en producción sin saturar la pantalla. |

---

### 3. Hallazgos detallados con evidencia en código

#### P0 — Seguridad, control interno y restos de demo (bloqueantes para producción)

- **P0.1 — Rol `Operator` tiene acceso al Simulador PTS-2:**
  - Evidencia: `frontend/src/permissions.ts:113-117` incluye `'simulator.access'` dentro del `Set` de `Operator`, lo que habilita la pestaña `Simulador PTS-2` en `frontend/src/components/Header.tsx:75`.
  - Impacto: Un pistero o cajero puede acceder a comandos de bajo nivel y pruebas del controlador.
  - Recomendación: Retirar `'simulator.access'` de `Operator` (y evaluar si `Supervisor` realmente lo necesita en estaciones productivas).

- **P0.2 — `QuickSwitchModal.tsx` expone el PIN y no actualiza el token Bearer:**
  - Evidencia:
    - `frontend/src/components/QuickSwitchModal.tsx:150-153` renderiza `Demo: Clave para {pendingSwitchUser.name} es {pendingSwitchUser.pin}`.
    - `frontend/src/components/QuickSwitchModal.tsx:35-41` llama a `api.verifyUserPin(...)` y luego a `onSwitchSuccess(pendingSwitchUser)` sin invocar `setAuthSession(token, ...)`, manteniendo en `localStorage`/memoria el token JWT del usuario anterior.
  - Impacto: Fuga de seguridad directa (cualquiera lee el PIN del supervisor/admin) y ruptura de auditoría en backend (las acciones posteriores siguen firmadas por el usuario previo).
  - Recomendación: Eliminar el texto `Demo: Clave...` (o condicionarlo estrictamente a un flag de desarrollo) y llamar a `setAuthSession(...)` usando el token retornado por el backend al completar el relevo.

- **P0.3 — Botón `Ver Contadores` sin control de permiso:**
  - Evidencia: `frontend/src/App.tsx:3776-3784` (`Ver Contadores`) se renderiza para todos los roles, sin `can('shift.report')` ni `can('shift.close')`.
  - Impacto: Expone totalizadores electrónicos del PTS-2 a roles operativos básicos.
  - Recomendación: Envolver con `can('shift.report') || can('shift.close')`.

- **P0.4 — Restos de datos y acciones de demo en componentes productivos:**
  - Evidencia:
    - `frontend/src/components/NozzleTransactionsModal.tsx:104` y `:339` (`R.U.C. 20459871402 • ESTACIÓN CENTRAL`).
    - `frontend/src/components/NozzleTransactionsModal.tsx:197` (botón `Simular Carga`).
    - `frontend/src/components/NozzleTransactionsModal.tsx:446` (etiqueta fija `Total Soles`).
    - `frontend/src/components/NozzleTransactionsModal.tsx:596` y `:602` (placeholder y botón `AUTO` con RUC quemado `20612048590`).
    - `frontend/src/components/LoginScreen.tsx:149` (pie fijo `Estación de Ventas #109 | Terminal IP: 192.168.1.140`).
  - Impacto: Mala percepción comercial frente al cliente y riesgo de emitir/simular datos ficticios en operación real.
  - Recomendación: Ocultar acciones de simulación fuera de `isSimulating`, reemplazar los datos quemados por `systemSettings` / `emitter_profile` de FacturacionOrba y retirar el botón `AUTO` de pruebas.

---

#### P1 — Fricción operativa en hora pico (pisteros y cajeros)

- **P1.1 — Faltan acciones contextuales por cara (`Autorizar` y `Detener` individual):**
  - Evidencia: En `frontend/src/components/PosDashboardView.tsx:332-415`, las acciones de la tarjeta solo muestran `Prepago` cuando `status === 'Idle'`, `Bloquear/Desbloquear` y `Ver`.
  - Impacto: Cuando una manguera pasa a `Ready` (levantada en modo manual) no aparece un botón directo de **Autorizar**, y cuando está `Dispensing` no hay botón **Detener cara** (solo existe `Parada Emerg. Total` en el header).
  - Recomendación: Mostrar CTA primario dinámico según estado:
    - `Idle` → `Prepago` (si aplica).
    - `Ready` → `Autorizar` (grande, verde, 1 toque).
    - `Dispensing` / `Fueling` → `Detener` (solo esa cara, vía `api.stopPump(d.id)`).
    - `Unpaid` / `EndOfTransaction` → `Cobrar ahora` (enfoca/abre `FiscalCheckoutModal`).

- **P1.2 — `PreAuthDialog.tsx` no está localizado por moneda ni país:**
  - Evidencia: `frontend/src/components/PreAuthDialog.tsx:113` muestra `p.fuelType.split(" ")[0]`; líneas `167-230` usan símbolo `$` fijo y presets `["10.00", "20.00", "45.00", "60.00"]` ignorando `currencySymbol` (`₡`, `S/`, `$`).
  - Impacto: En Costa Rica, ofrecer `$10 / $20 / $45` cuando se opera en colones induce errores graves al autorizar un surtidor.
  - Recomendación: Usar `currencySymbol` real y presets dinámicos:
    - `₡` (CR): `5000`, `10000`, `20000`, `30000`.
    - `S/` (PE): `20`, `50`, `100`, `150`.
    - `$` (USD): `10`, `20`, `40`, `60`.
    - Mostrar nombres comerciales (`Regular`, `Súper`, `Diésel`, `Gasohol 95`, etc.).

- **P1.3 — Falta vista global de "Todas las pendientes" con antigüedad (*drive-off*):**
  - Evidencia: `frontend/src/components/PosDashboardView.tsx:419-520` muestra en la columna `Ventas a cobrar` únicamente `sales` de la cara `selected`.
  - Impacto: Aunque `pendingAll` ya se calcula en memoria, no se ofrece una pestaña para ver y cobrar la cola completa de la estación ni detectar ventas pendientes con más de 3–5 minutos.
  - Recomendación: Agregar selector segmentado `Cara {id} (N)` | `Todas (M)` en la cabecera de la columna `Ventas a cobrar` y resaltar en ámbar/rojo los despachos con antigüedad > 3 / 5 min.

- **P1.4 — Duplicidad de UI entre columna derecha, modal `Ver` y `NozzleTransactionsModal.tsx`:**
  - Evidencia: Coexisten tres superficies para gestionar ventas pendientes de una cara.
  - Impacto: Confusión para el usuario nuevo, divergencia visual (tickets falsos vs. comprobantes reales de Orba) y mayor costo de mantenimiento.
  - Recomendación: Dejar `PosDashboardView` como cola única de cobro directo (siempre vía `FiscalCheckoutModal`), convertir el modal `Ver` en ficha técnica rápida de mangueras/estado/parada/totalizadores, y deprecar o retirar el flujo de facturación simulada de `NozzleTransactionsModal.tsx`.

- **P1.5 — Tarjeta de surtidor oculta el precio de los demás combustibles y cuál manguera está activa:**
  - Evidencia: `frontend/src/components/PosDashboardView.tsx:321-365` toma `firstFuel = d.nozzles[0]?.fuelType` y muestra únicamente ese `Precio base`.
  - Impacto: En caras multiproducto (ej. Regular / Súper / Diésel) el pistero no puede confirmar a primera vista qué manguera está levantada o despachando ni su precio.
  - Recomendación: Mostrar chips compactos por manguera (color + inicial/nombre corto + estado activo) y destacar el precio y volumen de la manguera en curso.

---

#### P2 — Ergonomía POS táctil, modo pistero y orientación comercial

- **P2.1 — Modo Consola / Kiosco para `Operator`:**
  - Evidencia: `frontend/src/components/Header.tsx:240-268` siempre muestra la barra de navegación superior incluso si el usuario solo tiene acceso a `Dashboard` (o `Dashboard` + `Ayuda`).
  - Impacto: Desperdicia ~60px verticales en tablets/pantallas POS de `1024×768` o `1366×768` y distrae al operador.
  - Recomendación: Ocultar automáticamente la barra de tabs cuando `Operator` solo tiene una vista operativa, dejando visible únicamente el logo, estado de enlace, campana y cambio rápido por PIN.

- **P2.2 — Legibilidad y áreas táctiles insuficientes para uso en pista:**
  - Evidencia: En `PosDashboardView.tsx`, múltiples etiquetas críticas usan `text-[9px]` / `text-[10px]`, checkboxes pequeños y un único tema oscuro.
  - Impacto: Baja legibilidad a distancia en caja o en tablets bajo sol directo, y mayor tasa de toques erróneos.
  - Recomendación: Subir tipografía operativa mínima a `12px` (`13–14px` para montos/estados), asegurar filas seleccionables ≥ `48px` de altura y planificar un toggle de **Tema claro / Alto contraste (exterior)**.

- **P2.3 — Aceleradores de caja: calculadora de vuelto, medio de pago en 1 toque y `Reimprimir último`:**
  - Evidencia: `FiscalCheckoutModal.tsx` agiliza la emisión de 1 clic, pero obliga a usar `<select>` para medio de pago y no ofrece cálculo de vuelto ni acceso directo a reimpresión del último tiquete desde la barra lateral.
  - Impacto: Ralentiza los pagos en efectivo durante filas largas.
  - Recomendación: Añadir botones táctiles de medio de pago (`Efectivo`, `Tarjeta`, `SINPE/Yape`), campo opcional `Recibe` con cálculo automático de `Vuelto`, y botón `Reimprimir último` en la columna `Menú` de `PosDashboardView.tsx`.

- **P2.4 — Chips compactos de salud operativa y fiscal:**
  - Evidencia: Hoy el estado del enlace PTS-2 y la cola offline de `FacturacionOrba` no tienen un indicador compacto permanente dentro de la consola.
  - Impacto: El cajero no sabe de un vistazo si la estación está en modo `Postpago` o `Autoservicio`, ni si hay comprobantes pendientes de reenvío fiscal.
  - Recomendación: Incorporar 3 chips en la barra superior de `PosDashboardView`: `PTS-2`, `Modo (Postpago/Autoservicio)` y `Orba (OK / N offline / Local)`.

---

#### P3 — Diferenciación comercial y escalabilidad

- **P3.1 — Asignación de pistero por isla / tag RFID y atajos de teclado (`F1–F12`):**
  - Permitir que cada pistero vea/cobre prioritariamente sus islas asignadas (estaciones medianas/grandes) y soportar atajos rápidos (`F2` cobrar seleccionada, `F4` tiquete rápido, `F8` reimprimir último, `Esc` cerrar modal) para estaciones con teclado físico.

- **P3.2 — Alertas sonoras y consistencia de idioma:**
  - Sonido suave configurable al levantar manguera en modo manual, al terminar un despacho o si una venta lleva > N min sin cobro.
  - Unificar términos técnicos en español (`Hose Pend.`, `Manguera-Batch`, `Regular Unleaded` → `Regular`).

---

### 4. Plan de mejora priorizado (Roadmap Antigravity)

| Ola | Duración estimada | Entregables clave | Impacto |
|---|---|---|---|
| **Ola 1 — Seguridad y limpieza comercial** | 1–2 días | Quitar `simulator.access` de `Operator`; corregir `QuickSwitchModal` (`setAuthSession` + ocultar PIN demo); proteger `Ver Contadores` con permisos; limpiar datos/botones demo en `NozzleTransactionsModal` y `LoginScreen`; localizar moneda y presets en `PreAuthDialog`. | Elimina riesgos P0 y errores visibles ante clientes. |
| **Ola 2 — Fluidez en hora pico** | 3–4 días | Botones contextuales por cara (`Autorizar`, `Detener`, `Cobrar ahora`); toggle `Cara actual / Todas las pendientes` con edad del despacho; indicador de manguera activa y precios múltiples en tarjeta; unificar cobro en `FiscalCheckoutModal`; botón `Reimprimir último`. | Reduce clics y riesgo de *drive-off* en pista. |
| **Ola 3 — Ergonomía táctil y modo pistero** | 3–5 días | Modo Kiosco para `Operator`; botones rápidos de medio de pago y calculadora de vuelto en `FiscalCheckoutModal`; tipografía mínima `12px` y filas táctiles ≥ `48px`; chips de salud `PTS-2 / Modo / Orba`; opción de tema claro/alto contraste para tablets en isla. | Experiencia lista para venta comercial en CR y PE. |
| **Ola 4 — Escala multi-pistero** | 1+ semana | Filtro por islas asignadas / tag RFID; atajos de teclado de caja; alertas sonoras configurables; métricas de desempeño y tiempos de cobro por pistero. | Diferenciador competitivo frente a sistemas heredados. |

<!-- /AI: anti-gravity -->

---

<!-- AI: copilot -->
## Análisis independiente — Copilot

### 1. Método de validación

- Revisión de `App.tsx`, `PosDashboardView.tsx`, `permissions.ts`, `Header.tsx`, `FiscalCheckoutModal.tsx` y flujo de acciones.
- Contraste del dashboard visible con la matriz de permisos.
- Prueba interactiva usando `Carlos Ruiz`, rol `Operator`.
- Enfoque: tareas reales de pista, protección del pistero, velocidad de cobro, claridad comercial y separación de soporte técnico.

### 2. Veredicto ejecutivo

GasNova **sí corresponde al dominio comercial de una estación de servicio moderna**: las caras son el objeto principal, las ventas terminan en cobro/facturación y la información en vivo está próxima a la acción. No conviene rediseñar el producto desde cero.

La debilidad principal no es visual sino de **límites de responsabilidad**. El dashboard actual es correcto para un Supervisor o Gerente, pero todavía mezcla demasiadas herramientas técnicas en el contexto de un Operador/Pistero.

**Calificación Copilot**

- Orientación al negocio: **7.5/10**.
- Flujo de caja y facturación: **7/10**.
- Separación Operador vs. soporte: **4/10**.
- Operación táctil con varias caras: **6.5/10**.
- Seguridad por rol: **4/10**.

**Conclusión:** estamos aproximadamente **70% alineados con una estación real**. La base comercial es válida; falta una capa expresa de “Modo Operador” y controles granulares antes de considerarla madura.

### 3. Comportamiento observado del rol Operator

La prueba con `Carlos Ruiz / Operator` mostró:

- Menú visible: `Dashboard`, `Simulador PTS-2`, `Ayuda`.
- Acciones visibles: preautorización, parada de emergencia total, contadores, cobro/facturación e historial.
- Acciones ocultas: cierre de turno y bloqueo de caras.

#### Hallazgo crítico

El pistero obtiene acceso a una herramienta de diagnóstico PTS-2 mientras carece de permisos explícitos para funciones comerciales como cobrar, emitir factura o consultar historial.

La matriz actual modela detalles técnicos, pero no las responsabilidades básicas de caja. Evidencia:

- `frontend/src/permissions.ts:113-117`: `Operator` incluye `simulator.access`.
- `frontend/src/permissions.ts:3-24`: no existe un grupo de permisos para ventas/cobro.
- `frontend/src/components/PosDashboardView.tsx:532-569`: el cobro/facturación se expone directamente al dashboard.

### 4. Hallazgos P0–P3

#### P0.1 — Cobro, factura e historial sin permiso propio

Todos los usuarios con dashboard pueden llegar al checkout porque `PosDashboardView` recibe siempre los callbacks comerciales. No existe diferencia explícita entre:

- Ver una venta.
- Cobrarla.
- Emitir tiquete.
- Emitir factura.
- Reimprimir.
- Consultar documentos.

**Corrección**

Agregar permisos backend/frontend:

- `sales.view_pending`
- `sales.collect`
- `sales.issue_ticket`
- `sales.issue_invoice`
- `sales.view_history`
- `sales.reprint`
- `sales.void` o anulación, si el negocio la necesita
- `pump.emergency_stop_selected`
- `pump.emergency_stop_all`

El backend debe validar la acción; ocultar el botón solo mejora UX, no sustituye autorización.

#### P0.2 — El simulador PTS-2 aparece como herramienta del Operador

Evidencia: `simulator.access` está incluido en `Operator` y `Header.tsx:75` lo usa para habilitar la pestaña.

**Corrección**

- Retirar el simulador de `Operator`.
- Mantenerlo en un rol de soporte o administrador.
- Evitar mezclar “Ayuda” operativa con “Consola cruda PTS-2”.

#### P0.3 — Avisos técnicos ofrecen acciones no autorizadas

Los banners de conciliación y precio/unidad de `App.tsx:3716-3739` muestran CTAs que ejecutan `setActiveTab('settings')`.

Aunque `Ajustes` no aparece en la navegación de Operador, una acción del dashboard puede entrar a la vista. Se observó durante la prueba interactiva.

**Corrección**

- Para Operador: mensaje simplificado, sin CTA técnico.
- Para Supervisor/Gerente: CTA según permiso.
- Proteger `activeTab` y el contenido, no solo la lista de pestañas.

#### P0.4 — “Ver Contadores” no está sujeto a permiso

`App.tsx:3777` muestra siempre el botón. No es una función de venta o cobro y no debería consumir espacio operativo del pistero.

**Corrección**

- Crear `pump.counters.view`.
- Ocultarlo a Operador.
- Moverlo a una inspección secundaria del Supervisor/Gerente.

#### P0.5 — La parada global tiene prioridad comercial excesiva

La acción está siempre visible para el Operador junto a tareas habituales. En una emergencia no es aceptable depender de una parada que afecta toda la pista.

**Corrección**

- Añadir parada de cara seleccionada.
- Reservar parada global a Supervisor/Gerente salvo política formal.
- Usar un diálogo táctil propio con cara, monto, estado y cantidad de surtidores afectados.
- Registrar motivo, operador y hora.

#### P1.1 — El panel todavía es “cara primero”, pero no “cliente/cobro primero”

Para una estación con cajas frecuentes, el operador necesita reconocer en segundos:

- Cuánto falta por cobrar.
- Qué venta lleva más tiempo.
- Si pertenece a una sola cara o a varias.
- Qué forma de pago espera registrar.

Hoy la columna lateral depende de una cara seleccionada.

**Corrección**

Agregar encima de la grilla:

- Pendientes de cobro.
- Importe total pendiente.
- Tiempo de la pendiente más antigua.
- Caras despachando.
- Caras sin señal.
- Cobrado en el turno.

Agregar selector `Cara seleccionada / Todas las pendientes`.

#### P1.2 — Cobro y facturación deben separarse semánticamente

“Cobrar / Facturar Cara” mezcla dos decisiones distintas en un único botón. El sistema puede cobrar en efectivo o emitir una factura, pero ambas acciones no tienen la misma intención.

**Corrección**

1. Seleccionar venta.
2. Confirmar resumen y total.
3. Elegir documento.
4. Elegir medio/condición.
5. Emitir y cerrar.

CTA principal recomendado: **Cobrar venta**.  
CTA siguiente: **Tiquete / Factura**.

#### P1.3 — El checkout múltiple necesita un control de confianza

La selección global permite combinar caras y combustibles. Es útil comercialmente, pero aumenta el riesgo de aceptar un total equivocado.

**Corrección**

Antes de confirmar:

- Identificar cada cara por fila.
- Mostrar cuántas caras contiene el lote.
- Exigir confirmación si hay más de una cara.
- No limpiar selección hasta que el backend confirme.
- Indicar claramente contingencia o reintento.

#### P1.4 — La preautorización necesita identificar la manguera

El botón de tarjeta utiliza el primer combustible de la cara (`PosDashboardView.tsx:419`). En caras multiproducto, el operador puede asumir que está autorizando una manguera distinta.

**Corrección**

- Mostrar nombre/color del combustible en el botón.
- Elegir manguera antes del monto.
- Deshabilitar si existe una manguera activa.
- Confirmar: “Cara X — Regular — 20.00”.

#### P1.5 — Estados correctos, pero prioridad visual mejorable

El uso de texto más color es una buena base. Sin embargo, todas las tarjetas tienen una densidad similar incluso cuando una requiere acción inmediata.

Orden visual recomendado:

1. Pendiente de cobro antigua.
2. Sin señal.
3. Manguera levantada esperando autorización.
4. Despachando.
5. Autorizada.
6. En reposo.

Agregar tiempo en estado, por ejemplo: “Cobro pendiente · 03:42”.

#### P2.1 — La terminal necesita “Modo POS / Operador”

El diseño completo sirve para administración, pero el pistero debe recibir una vista con menos navegación y más área táctil.

**Características**

- Ocultar navegación técnica completa.
- Mostrar solo Dashboard, Historial, Ayuda y cambio de usuario.
- Tipografía operativa mínima de 12–14 px.
- Controles críticos de al menos 44–48 px.
- Alto contraste disponible.
- Teclado numérico para prepago.
- Botones de medio de pago rápidos en caja.

#### P2.2 — El lenguaje debe dividirse por audiencia

El Operador no necesita “conciliación”, “totalizadores”, “unidad nativa” o “simulador”.

Uso recomendado:

| Técnico | Operador |
|---|---|
| Conciliación | Venta por revisar |
| Totalizadores | Contadores del surtidor |
| Unidad nativa | Unidad del equipo |
| Simulador PTS-2 | Oculto |
| Bajada | Pendiente/registro |
| EndOfTransaction | Despacho terminado |

#### P2.3 — La auto-consolidación exige una política comercial explícita

Asumir un despacho como `Cash` cuando vence puede ocultar diferencias de caja. No es equivalente a recibir dinero.

**Corrección**

- Separar estado de “venta cerrada” y “venta pagada”.
- Una venta automática debe pasar a excepción supervisable.
- Registrar qué método de pago automático se aplicó y por qué.
- Mostrar indicador de posibles ventas autoconvertidas al Supervisor.

#### P2.4 — Falta aceleración de caja

Para hora pico conviene incorporar:

- Efectivo, tarjeta y transferencia en un toque.
- Cálculo de vuelto.
- Reimprimir último comprobante.
- Duplicar/consultar documento.
- Atajos `F2`, `F4` y `Esc` opcionales.
- Recordar el medio de pago más reciente solo si la política local lo permite.

#### P3.1 — Organizar la operación por isla, pistero o ubicación

El sistema soporta 25 caras, pero no se observó una agrupación funcional por isla o responsabilidad.

**Mejora futura**

- Filtrar “Mis caras”.
- Etiquetar isla o ubicación.
- Alertas sonoras configurables.
- Priorización por asignación del operador.
- Métricas por pistero sin penalizar operaciones legítimas.

### 5. Propuesta de arquitectura UX

#### Pantalla Operador recomendada

**Encabezado corto**

- Usuario activo.
- Turno.
- Estado simplificado API/PTS-2.
- Hora.
- Cambio de usuario.

**Resumen comercial**

- Por cobrar.
- Total pendiente.
- En despacho.
- Sin señal.

**Grilla de caras**

- Tarjeta ordenada por prioridad.
- Estado textual.
- Manguera activa.
- Monto/volumen en vivo.
- Acción contextual.

**Panel de caja**

- Ventas de la cara o todas.
- Selección con checkbox grande.
- Resumen visible.
- Cobro principal.
- Factura/tiquete y reimpresión como acciones secundarias.

**Menú reducido**

- Historial de mi turno.
- Comprobantes.
- Ayuda.

### 6. Priorización Copilot

1. **P0 — Protección por rol**: permisos comerciales, retiro del simulador, bloqueo de configuración y contadores.
2. **P0 — Emergencia**: parada de cara y parada global separadas.
3. **P1 — Modo Operador**: pantalla compacta, táctil y sin ruido técnico.
4. **P1 — Checkout por pasos**: selección, resumen, documento, pago, confirmación.
5. **P1 — Todas las pendientes**: cola global y antigüedad.
6. **P1 — Manguera explícita**: no ocultar qué producto se preautoriza.
7. **P2 — Caja rápida**: vuelto, pagos rápidos, reimpresión.
8. **P2 — Auto-consolidación**: convertir vencimiento en excepción, no cobro ciego.
9. **P3 — Islas/asignación y métricas**.

### 7. Criterios de aceptación sugeridos

- Un Operador no puede abrir Ajustes, simulador o conciliación, incluso por navegación directa.
- Un Operador no puede ejecutar parada global.
- Parar una cara no altera las demás.
- El pistero identifica la manguera a autorizar antes de confirmar.
- Cancelar checkout mantiene todas las ventas pendientes.
- Un cobro múltiple muestra cantidad de caras, líneas y total.
- La venta más antigua aparece primero en “Todas las pendientes”.
- Con 25 caras, una venta se localiza en menos de 5 segundos.
- El flujo normal requiere entre 2 y 4 toques.
- El auto-consolidado no se confunde con efectivo recibido sin evidencia.
- Las pruebas verifican permisos en frontend y backend.

<!-- /AI: copilot -->

---

## Consolidado (Antigravity + Copilot)

### 1. Coincidencias críticas (alta prioridad inmediata)

1. **Retirar el simulador PTS-2 de `Operator`.**
2. **Restringir contadores y herramientas técnicas por permiso.**
3. **Corregir relevo por PIN/token y eliminar exposición demo.**
4. **Separar parada individual y parada global.**
5. **Crear un flujo único de cobro; retirar caminos de facturación legado.**
6. **Añadir cola global de pendientes con antigüedad.**
7. **Localizar moneda, precios y presets de prepago.**
8. **Mostrar qué manguera/combustible se autoriza o despacha.**
9. **Crear modo Operador táctil con tipografía y botones más grandes.**
10. **Mover mensajes de conciliación/unidad fuera del flujo del pistero.**

### 2. Aportes únicos de Antigravity

- Comparativa explícita con POS comerciales LATAM y equipos estándar.
- Problema de token Bearer en cambio rápido de usuario y PIN visible en demo.
- Presets y nombres comerciales localizados para CR/PE.
- Reducción de datos/acciones de demo.
- Atajos de teclado, asignación de islas y alertas sonoras.

### 3. Aportes únicos de Copilot

- Prueba real del dashboard con `Operator`.
- Confirmación de que Ajustes podía invocarse desde avisos técnicos aunque estuviera oculto en navegación.
- Falta de permisos específicos de caja/facturación.
- Separación explícita entre cobro, documento y medio de pago.
- Riesgo comercial de auto-consolidar como efectivo sin evidencia.
- Modelo de KPIs operativos y priorización por urgencia.

### 4. Backlog consolidado final
| Prioridad | Ítem | Origen | Estado |
|---|---|---|---|
| P0 | Retirar simulador y otras herramientas técnicas de Operador | Ambos | Pendiente |
| P0 | Corregir relevo de usuario, token y exposición de PIN demo | Antigravity | Pendiente |
| P0 | Proteger contadores, conciliación y Ajustes en frontend + backend | Ambos | Pendiente |
| P0 | Separar parada de cara y parada global con auditoría | Ambos | Pendiente |
| P0 | Crear permisos `sales.*` para cobro, comprobantes e historial | Copilot | Pendiente |
| P1 | Botones contextuales por estado: autorizar, detener y cobrar | Antigravity | Pendiente |
| P1 | Cola global de pendientes y antigüedad | Ambos | Pendiente |
| P1 | Unificar cobro en un solo checkout | Antigravity | Pendiente |
| P1 | Separar pasos de cobro, documento y pago | Copilot | Pendiente |
| P1 | Confirmación clara del lote multi-cara y manguera activa | Ambos | Pendiente |
| P1 | Moneda, nombres de combustible y presets por país | Antigravity + Copilot | Pendiente |
| P1 | Modo Operador/Kiosco táctil, sin navegación administrativa | Ambos | Pendiente |
| P1 | KPIs operativos de pendientes, total y caras en atención | Copilot | Pendiente |
| P2 | Vuelto, pagos rápidos y reimpresión del último comprobante | Ambos | Pendiente |
| P2 | Reglas seguras de auto-consolidación; separar cierre y cobro | Copilot | Pendiente |
| P2 | Limpiar componentes y datos demo | Antigravity | Pendiente |
| P2 | Chips de salud PTS-2, modo y contingencia fiscal | Antigravity | Pendiente |
| P3 | Islas, “Mis caras”, RFID, alertas sonoras y atajos | Antigravity | Pendiente |
| P3 | Métricas de atención, cobro, contingencias y errores | Ambos | Pendiente |

### 5. Decisión recomendada

No rehacer el dashboard. Ejecutar primero la **Fase P0 de seguridad y roles**, seguida de un **Modo Operador** y un checkout comercial guiado. Esta secuencia preserva las funciones existentes mientras elimina el riesgo principal: presentar una consola técnica como si fuera una caja de pista.

## Implementación realizada (Copilot)

### Entregado

- Creado `Modo Operador` sin navegación administrativa.
- `Operator` ya no recibe `simulator.access`.
- Agregados permisos comerciales separados (`sales.*`).
- Separado permiso de parada individual y parada general.
- Parada general y contadores solo visibles para roles autorizados.
- Agregada acción contextual **Parar cara** durante un despacho.
- Alertas técnicas sin enlaces a Ajustes para Operador.
- El relevo rápido actualiza el token Bearer del nuevo usuario.
- Eliminada la exposición del PIN demo en relevo.
- Ocultado el simulador de flujo para Operador.
- Botones y panel principal ampliados en modo Operador.
- Mantienen el rol Operador: prepago, cobro, facturación, historial, comprobantes y parada individual.
- Protección backend añadida para parada general, bloqueo/desbloqueo y contadores.

### Validación

- Build frontend correcto.
- TypeScript correcto.
- Playwright: 7/7 pruebas aprobadas.
- Pruebas backend: 35/35 aprobadas.
- Verificación interactiva de Operador:
  - Sin simulador PTS-2.
  - Sin contadores técnicos.
  - Sin parada general.
  - Sin acciones de conciliación/configuración.
  - Sin simulador de flujo.
  - Con prepago, historial, facturación y cobro.

### Pendiente para siguiente fase

- Separar visualmente “Cobrar” de “Emitir factura/tiquete”.
- Resumen de cobro múltiple con cantidad de caras.
- Cola global de todas las ventas pendientes y antigüedad.
- Cálculo de vuelto y medios de pago rápidos.
- Validación backend de permisos `sales.*` por operación.
- KPIs comerciales del turno.
- Pruebas automatizadas específicas del rol Operador.
