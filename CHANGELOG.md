# Changelog — GasNova

Registro de qué trae cada versión (el número en [VERSION](VERSION) es la fuente
de verdad — se ve en el footer del POS, en el login y en `GET /version`).
Cada cambio notable de una sesión de trabajo se agrega aquí **en la misma
sesión**, antes de cerrar el tema.

| Versión | Fecha | Resumen |
|---|---|---|
| 1.6.0 | 2026-12-24 | Rediseño GasNova · Caja con sidebar ocultable al 100% en POS (drawer en 1 clic), cuadritos compactos hasta 50 surtidores con modal multi-producto, cierre automático de ventas al cobrar, historial de facturas creadas con columna Turno y conversión Tiquete→Factura (NC+FE), Total Recaudado + Total Ventas del Turno y medios de pago actualizados en cierre, contadores con fallback `PumpGetLastSavedTotals`, e integración FacturacionOrba v2 con país automático por API Key. |
| 1.5.0 | 2026-08-26 | Historial de Cierres: columnas "Apertura" y "Cierre" (suma de contadores mecánicos de todas las caras) en el listado, más buscador (turno/operador/monto) y filtro por rango de fechas ("Desde"/"Hasta"), igual que el historial de ventas. |
| 1.4.1 | 2026-08-26 | La columna "Dif." de contadores (cierre de turno e historial de cierres) ahora marca explícitamente **"Faltante"** en rojo cuando el PTS despachó más de lo que el sistema vendió/cobró, y "Exceso" en ámbar en el caso contrario — antes solo se veía el número con color, sin etiqueta. |
| 1.4.0 | 2026-08-26 | Nuevo "Historial de Cierres" (Reporte Turno): lista de turnos ya cerrados con su comparación de contadores mecánicos del PTS-2 (apertura/cierre) vs ventas del sistema, antes solo visible en el momento del cierre/recibo impreso. Nuevos endpoints `GET /shifts/closures` y `GET /shifts/{shift_id}/closure`. Modal renderizado vía portal a `document.body` (el contenedor de la pestaña rompía `position: fixed`). El guardado de contadores entre cierres (apertura del turno siguiente = cierre del anterior) ya existía y se confirmó funcionando correctamente end-to-end. |
| 1.3.1 | 2026-08-26 | Filtro por rango de fechas ("Desde"/"Hasta") en el modal de Historial de ventas, combinable con el buscador de texto, más botón "Limpiar" para resetear ambos filtros. |
| 1.3.0 | 2026-08-26 | Modal de "Historial de ventas" rediseñado: más grande (85vh, max-w-5xl), buscador (cara/combustible/documento/monto), columna "Documento" (tipo de comprobante), y se quitó el footer de "Total cobrado". |
| 1.2.2 | 2026-08-26 | Botones del header del Dashboard más compactos (92px, texto/íconos más chicos) y "Parada de Emergencia General" acortado a "Parada Emerg. Total" para que quepa mejor. |
| 1.2.1 | 2026-08-26 | Fix: "Bloquear/Desbloquear Todas" no reaccionaba porque usaba `window.confirm` nativo (poco fiable en terminales POS/kiosko) — reemplazado por un modal de confirmación propio de la app. También se unificó el tamaño de los 4 botones del header del Dashboard (Parada de Emergencia, Bloquear Todas, Ver Contadores, Cerrar Turno). |
| 1.2.0 | 2026-08-26 | Botón "Bloquear/Desbloquear" por cara en el Dashboard (mismo lockPump/unlockPump real al PTS-2 que ya existía pero sin trigger en la UI), y botón general "Bloquear Todas"/"Desbloquear Todas" junto a "Parada de Emergencia General". |
| 1.1.1 | 2026-08-26 | El botón "Prepago" del Dashboard ahora respeta el Modo de Operación: se oculta cuando está en "Autoservicio (autoriza solo)", ya que ahí la cara se autoriza sola al descolgar la pistola. |
| 1.1.0 | 2026-08-26 | Rediseño del Dashboard a POS de 2 columnas (productos + ventas a cobrar), cobro directo sin carrito intermedio (individual, combinado entre caras, o todas), modal de resumen por cara, botón "Prepago" para autorizar despacho (Por Monto/Volumen o Tanque Lleno) reconectado a `PreAuthDialog`, historial de ventas ya cobradas (separado de las pendientes), y limpieza de UI (se quitó "Nueva Cara" del Dashboard, textos redundantes). |
| 1.0.0 | 2026-08-24 | Primera versión versionada: badge de versión visible en POS/login/`/version`, toggle WebSocket/HTTP-push para el PTS-2, locking de capturas concurrentes de transacciones, cooldown de autorizaciones fallidas, envío de prepago al confirmar sin esperar manguera. |

## Cómo se actualiza

1. Al terminar un cambio funcional relevante (no un typo o un ajuste visual
   trivial), bump del número en `VERSION` siguiendo semver:
   - **patch** (x.y.**Z**): fix que no cambia comportamiento visible.
   - **minor** (x.**Y**.0): funcionalidad nueva o rediseño de una vista.
   - **major** (**X**.0.0): cambio que rompe compatibilidad o reestructura a fondo.
2. Agregar una fila nueva arriba de la tabla con la fecha real y un resumen
   de una línea de lo que cambió (no una lista exhaustiva de archivos).
3. Si se está corriendo en Docker, reconstruir con
   `GIT_COMMIT`/`BUILD_TIME`/`APP_VERSION` (ver comentario en
   `docker-compose.dev.yml`) para que el badge del footer refleje la versión
   nueva; en local (`uvicorn`/`vite dev`) basta con exportar `APP_VERSION` y
   `VITE_APP_VERSION` y reiniciar ambos procesos.
