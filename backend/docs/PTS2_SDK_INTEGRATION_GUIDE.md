# PTS-2 SDK Integration Guide

Integracion basica del controlador PTS-2 usando el protocolo `jsonPTS`.

## Descripcion

El controlador PTS-2 permite controlar:

- Surtidores de combustible
- Tanques ATG
- Lectores RFID
- Price boards
- GPS
- Monitoreo remoto

mediante una API JSON sobre HTTP/HTTPS.

El sistema actua como middleware entre el software POS/backend y los dispositivos fisicos del patio.

## Comunicacion

Endpoint HTTP:

```text
http://IP_DEL_PTS/jsonPTS
```

Endpoint HTTPS:

```text
https://IP_DEL_PTS/jsonPTS
```

Para el equipo probado en este proyecto:

```text
https://192.168.50.117/jsonPTS
```

con `Digest Authentication` y certificado no verificado.

## Autenticacion

El PTS-2 soporta:

- Basic Authentication
- Digest Authentication

En el SDK:

```env
PTS2_AUTH_TYPE=basic
```

o:

```env
PTS2_AUTH_TYPE=digest
```

## Headers HTTP

```http
POST /jsonPTS HTTP/1.1
Content-Type: application/json; charset=utf-8
Accept: */*
Authorization: Basic XXXXX
```

Con Digest, `requests` negocia el encabezado `Authorization` automaticamente.

## Estructura general de request

```json
{
  "Protocol": "jsonPTS",
  "Packets": [
    {
      "Id": 1,
      "Type": "PumpGetStatus",
      "Data": {
        "Pump": 1
      }
    }
  ]
}
```

Equivalente con el SDK:

```python
from pts2_sdk import PTS2Client

with PTS2Client.from_env() as client:
    status = client.pumps.get_status(1)
    print(status)
```

## Comandos principales

### 1. Obtener estado del surtidor

jsonPTS:

```json
{
  "Protocol": "jsonPTS",
  "Packets": [
    {
      "Id": 1,
      "Type": "PumpGetStatus",
      "Data": {
        "Pump": 1
      }
    }
  ]
}
```

SDK:

```python
client.pumps.get_status(1)
```

Estados posibles:

- `PumpIdleStatus`
- `PumpFillingStatus`
- `PumpEndOfTransactionStatus`
- `PumpOfflineStatus`

### 2. Autorizar venta por volumen

jsonPTS:

```json
{
  "Protocol": "jsonPTS",
  "Packets": [
    {
      "Id": 2,
      "Type": "PumpAuthorize",
      "Data": {
        "Pump": 1,
        "Nozzle": 1,
        "Type": "Volume",
        "Dose": 20
      }
    }
  ]
}
```

SDK:

```python
client.pumps.authorize_volume(pump_id=1, nozzle=1, volume=20)
```

Tambien:

```python
client.pumps.authorize(pump_id=1, nozzle=1, volume=20)
```

### 3. Autorizar venta por importe

jsonPTS:

```json
{
  "Protocol": "jsonPTS",
  "Packets": [
    {
      "Id": 3,
      "Type": "PumpAuthorize",
      "Data": {
        "Pump": 1,
        "Nozzle": 1,
        "Type": "Amount",
        "Dose": 500
      }
    }
  ]
}
```

SDK:

```python
client.pumps.authorize_amount(pump_id=1, nozzle=1, amount=500)
```

Tambien:

```python
client.pumps.authorize(pump_id=1, nozzle=1, amount=500)
```

### 4. Autorizar llenado libre

jsonPTS:

```json
{
  "Protocol": "jsonPTS",
  "Packets": [
    {
      "Id": 4,
      "Type": "PumpAuthorize",
      "Data": {
        "Pump": 1,
        "Nozzle": 1
      }
    }
  ]
}
```

SDK:

```python
client.pumps.authorize_free(pump_id=1, nozzle=1)
```

### 5. Detener surtidor

SDK:

```python
client.pumps.stop(1)
```

jsonPTS generado:

```json
{
  "Protocol": "jsonPTS",
  "Packets": [
    {
      "Id": 5,
      "Type": "PumpStop",
      "Data": {
        "Pump": 1
      }
    }
  ]
}
```

### 6. Paro de emergencia

Una bomba:

```python
client.pumps.emergency_stop(1)
```

Todas las bombas:

```python
client.pumps.emergency_stop_all()
```

El paro general envia `Pump: 0`.

### 7. Suspender venta

```python
client.pumps.suspend(1)
```

### 8. Reanudar venta

```python
client.pumps.resume(1)
```

### 9. Obtener informacion de transaccion

```python
client.pumps.get_transaction_information(1)
```

### 10. Cerrar transaccion

```python
client.pumps.close_transaction(1)
```

### 11. Leer totales electronicos

```python
client.pumps.get_totals(1)
```

### 12. Obtener precios

```python
client.pumps.get_prices(1)
```

### 13. Cambiar precios

```python
client.pumps.set_prices(
    pump_id=1,
    prices=[
        {
            "Nozzle": 1,
            "Price": 23.99,
        }
    ],
)
```

### 14. Leer display del surtidor

```python
client.pumps.get_display_data(1)
```

### 15. Bloquear surtidor

```python
client.pumps.lock(1)
```

### 16. Desbloquear surtidor

```python
client.pumps.unlock(1)
```

## Ejemplo Python con requests

```python
import requests
from requests.auth import HTTPDigestAuth

PTS_IP = "192.168.50.117"
URL = f"https://{PTS_IP}/jsonPTS"

USER = "admin"
PASSWORD = "admin"

payload = {
    "Protocol": "jsonPTS",
    "Packets": [
        {
            "Id": 1,
            "Type": "PumpGetStatus",
            "Data": {
                "Pump": 1
            }
        }
    ]
}

response = requests.post(
    URL,
    json=payload,
    auth=HTTPDigestAuth(USER, PASSWORD),
    verify=False,
)

print(response.json())
```

## Flujo tipico POS

1. `PumpGetStatus`
2. `PumpAuthorize`
3. `PumpGetStatus` en polling
4. Esperar `PumpEndOfTransactionStatus`
5. `PumpGetTransactionInformation`
6. `PumpCloseTransaction`

Ejemplo SDK:

```python
from pts2_sdk import PTS2Client

with PTS2Client.from_env() as client:
    status = client.pumps.get_status(1)
    print(status)

    client.pumps.authorize_amount(pump_id=1, nozzle=1, amount=500)

    while True:
        status = client.pumps.get_status(1)
        if status.status == "PumpEndOfTransactionStatus":
            break

    transaction = client.pumps.get_transaction_information(1)
    client.pumps.close_transaction(1)
    print(transaction)
```

## Caracteristicas del PTS-2

- Hasta 120 surtidores
- Hasta 20 tanques
- HTTP / HTTPS
- SSL/TLS 1.2
- JSON API
- WebSocket
- RFID
- ATG
- Price boards
- Reportes
- GPS
- Upload a servidor remoto

## Referencias

- PTS-2 Technical Guide
- jsonPTS Communication Protocol
- Technotrade LLC

## Operación automática por bomba

GasNova permite consultar y configurar la autorización y el cierre automáticos
mediante `PumpGetAutomaticOperation` y `PumpSetAutomaticOperation`. El panel
**Configuraciones → Operación automática por bomba** no consulta ni aplica cambios
al abrirse: seleccione la bomba, pulse **Consultar bomba**, edite ambos controles y
pulse **Aplicar a bomba … y verificar**. Las escrituras requieren Admin o Manager.

- `State`: `On` autoriza automáticamente al levantar la pistola; `Off` lo desactiva.
- `AutoCloseTransaction`: `On` cierra al finalizar el despacho; `Off` lo desactiva.
- Si el controlador omite `AutoCloseTransaction` en la respuesta, su valor efectivo
  es igual a `State`. El SDK normaliza esa respuesta para que la interfaz muestre
  ambos estados efectivos, incluso cuando son distintos.
- El modo permanece activo con el POS conectado. No detecta una desconexión del POS.
  La primera autorización recibida controla la transacción. La autorización
  automática es a tanque lleno; un preset puede introducirse en el surtidor.
- Cerrar en el controlador no equivale a cobrar en GasNova. Las ventas sin turno
  asociado requieren revisión mediante el flujo de conciliación.

### SDK

`client.pumps.get_automatic_operation(pump_id)` devuelve `PumpAutomaticOperation`
con `pump`, `state` y `auto_close_transaction`. Acepta bombas 1–100.

`client.pumps.set_automatic_operation(pump_id, state, auto_close_transaction=None)`
escribe y verifica ambos estados con una nueva lectura. Omitir el tercer argumento
hace que el cierre herede `state`, según jsonPTS. Un error o timeout no provoca un
reintento de escritura en este método. Si la verificación falla, consulte el estado
antes de volver a escribir: el cambio puede haberse aplicado.

### API

- `GET /configuration/pumps/{pump_id}/automatic-operation`: solo consulta.
- `PUT /configuration/pumps/{pump_id}/automatic-operation`: requiere ambos campos
  explícitos, por ejemplo `{"state":"Off","auto_close_transaction":"On"}`.
  Devuelve `data` con `Pump`, `State` y `AutoCloseTransaction` tras verificar.

Estas operaciones no se ejecutan en el arranque ni en las migraciones. La entrega
se valida con un controlador simulado; no activa el modo en un equipo físico.
No incluye el timeout de cierre mencionado por Technotrade, detección automática
de caída del POS ni importación de archivos históricos. La consulta de totalizadores
guardados se describe en la sección siguiente.

### Pruebas

El backend incluye contratos y permisos en `tests/test_automatic_operation.py`
y `tests/api/test_automatic_operation_api.py`. Para la interfaz, desde `frontend`:

```sh
npx playwright install chromium
npm run test:browser
```

Si Chrome ya está instalado, puede usarse
`PLAYWRIGHT_CHANNEL=chrome npm run test:browser`. El servidor de prueba utiliza el
puerto 3109 y una página aislada del panel con respuestas de API interceptadas.


## Totalizadores guardados en memoria

`client.pumps.get_last_saved_totals(pump_id)` envía una sola solicitud
`PumpGetLastSavedTotals` y devuelve `PumpLastSavedTotals` con `pump` y `nozzles`.
Cada manguera contiene `nozzle`, `volume`, `amount` y, opcionalmente,
`fuel_grade_id` y `fuel_grade_name`. Los valores conservan sus unidades nativas.
Se validan bomba 1–100, mangueras 1–6 sin duplicados y contadores finitos no
negativos. Una lista vacía significa ausencia de datos; no se crean contadores cero.

El endpoint autenticado `GET /pumps/{pump_id}/last-saved-totals` devuelve `data` con
`Pump`, `Nozzles`, `source: "PumpGetLastSavedTotals"`, `native_unit` (`L`, `galUS`
o `null`) y `queried_at` en UTC. `queried_at` es la hora de consulta en GasNova,
no la fecha de medición del surtidor, que esta respuesta del protocolo no incluye.
Los importes tampoco se convierten ni se les asigna una moneda supuesta.

En **Configuraciones → Totalizadores guardados por bomba**, seleccione una bomba
y pulse **Consultar totalizadores guardados**. No hay consulta al abrir el panel.
Se muestran todas las mangueras devueltas, incluso si no están en el mapeo local.
Cambiar de bomba o fallar una nueva consulta limpia los valores anteriores.

Según jsonPTS R137, secciones 127–128 (páginas 191–192), esta operación requiere
que la lectura automática de totalizadores esté previamente habilitada en el
controlador (parámetro de bomba 2.6 indicado por Technotrade). Los valores se
actualizan después de ventas, reconexiones y el arranque del controlador. La
consulta no confirma por sí sola que estén actualizados, no habilita ese parámetro
y no recurre a `PumpGetTotals` cuando falla.

La lectura directa de totalizadores usada en cierres de turno continúa siendo
`PumpGetTotals` → `PumpGetStatus` → `PumpTotals`. Esta consulta guardada es
independiente y no reemplaza esas capturas ni modifica turnos, ventas o parámetros.

Pruebas: `tests/test_last_saved_totals.py`,
`tests/api/test_last_saved_totals_api.py` y
`frontend/tests/browser/saved-totals.spec.ts`. Usan transportes simulados, SQLite
local de pruebas e interceptación de HTTP en el navegador, sin acceso al PTS-2 físico.
