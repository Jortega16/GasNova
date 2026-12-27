"""Tests para el puente bidireccional WebSocket PTS-2 (/ptsWebSocket)."""

from __future__ import annotations

import threading
import time
from types import SimpleNamespace

from fastapi import FastAPI
from fastapi.testclient import TestClient

from pts2_api.pts_ws_bridge import HybridPTS2Transport, PTS2WebSocketBridge, pts_ws_bridge
from pts2_api.routers.websocket import router as ws_router


class _FakeHttpTransport:
    def __init__(self) -> None:
        self.calls: list[dict] = []

    def post(self, payload: dict) -> dict:
        self.calls.append(payload)
        return {
            "Protocol": "jsonPTS",
            "Packets": [
                {"Id": p["Id"], "Type": "PumpIdleStatus", "Data": {"Pump": p.get("Data", {}).get("Pump", 1)}}
                for p in payload.get("Packets", [])
            ],
        }

    def close(self) -> None:
        pass


def test_bidirectional_command_over_pts_websocket_and_http_fallback():
    app = FastAPI()
    app.include_router(ws_router)
    app.state.pts2_client = SimpleNamespace()
    app.state.pump_auth_shifts = {}

    fake_http = _FakeHttpTransport()
    hybrid = HybridPTS2Transport(fake_http, pts_ws_bridge, ws_timeout=1.5)

    # 1) Sin socket conectado, cae automáticamente a HTTP
    assert pts_ws_bridge.is_connected is False
    http_resp = hybrid.post({"Protocol": "jsonPTS", "Packets": [{"Id": 7, "Type": "PumpGetStatus", "Data": {"Pump": 1}}]})
    assert http_resp["Packets"][0]["Id"] == 7
    assert len(fake_http.calls) == 1

    client = TestClient(app)
    with client.websocket_connect("/ptsWebSocket", headers={"x-pts-id": "TEST-PTS-1"}) as ws:
        # Ping entrante del PTS-2 funciona normalmente
        ws.send_json({"Protocol": "jsonPTS", "Packets": [{"Id": 1, "Type": "Ping"}]})
        pong = ws.receive_json()
        assert pong["Packets"][0]["Type"] == "Pong"
        assert pong["Packets"][0]["Id"] == 1
        assert pts_ws_bridge.is_connected is True

        # Enviar comando bidireccional desde otro hilo mientras /ptsWebSocket responde
        result_holder: dict = {}

        def _send_cmd() -> None:
            result_holder["resp"] = hybrid.post({
                "Protocol": "jsonPTS",
                "Packets": [{"Id": 42, "Type": "PumpGetStatus", "Data": {"Pump": 1}}],
            })

        t = threading.Thread(target=_send_cmd, daemon=True)
        t.start()

        # El servidor debe haber enviado el comando por el mismo WebSocket con Id >= 100_000_000
        outgoing = ws.receive_json()
        cmd_pkt = outgoing["Packets"][0]
        assert cmd_pkt["Type"] == "PumpGetStatus"
        assert cmd_pkt["Id"] >= 100_000_000

        # Simular respuesta del PTS-2 con ese mismo wire_id
        ws.send_json({
            "Protocol": "jsonPTS",
            "Packets": [
                {
                    "Id": cmd_pkt["Id"],
                    "Type": "PumpFillingStatus",
                    "Data": {"Pump": 1, "Nozzle": 1, "Volume": 12.34, "Amount": 9131.6},
                }
            ],
        })

        t.join(timeout=2.0)
        assert not t.is_alive()
        assert "resp" in result_holder
        resp_pkt = result_holder["resp"]["Packets"][0]
        assert resp_pkt["Id"] == 42  # Id original restaurado
        assert resp_pkt["Type"] == "PumpFillingStatus"
        assert resp_pkt["Data"]["Amount"] == 9131.6
        # No se tocó HTTP
        assert len(fake_http.calls) == 1

        # SetRemoteServerConfiguration siempre sale por HTTP para no cortar el socket
        hybrid.post({"Protocol": "jsonPTS", "Packets": [{"Id": 99, "Type": "SetRemoteServerConfiguration", "Data": {}}]})
        assert len(fake_http.calls) == 2

        st = pts_ws_bridge.status()
        assert st["connected"] is True
        assert st["pts_id"] == "TEST-PTS-1"
        assert st["commands_ok"] >= 1
        assert st["last_rtt_ms"] is not None

    # 2) Al desconectar el WS, vuelve a HTTP limpiamente
    time.sleep(0.05)
    assert pts_ws_bridge.is_connected is False
    fallback_resp = hybrid.post({"Protocol": "jsonPTS", "Packets": [{"Id": 8, "Type": "PumpGetStatus", "Data": {"Pump": 1}}]})
    assert fallback_resp["Packets"][0]["Id"] == 8
    assert len(fake_http.calls) == 3
    hybrid.close()


def test_bridge_cooldown_fallback_when_no_response():
    bridge = PTS2WebSocketBridge()
    fake_http = _FakeHttpTransport()
    hybrid = HybridPTS2Transport(fake_http, bridge, ws_timeout=0.05)
    assert bridge.can_send_commands is False
    resp = hybrid.post({"Protocol": "jsonPTS", "Packets": [{"Id": 3, "Type": "PumpGetStatus", "Data": {"Pump": 1}}]})
    assert resp["Packets"][0]["Id"] == 3
    assert len(fake_http.calls) == 1


def test_upload_pump_transaction_updates_live_state_and_notifies(monkeypatch):
    import asyncio
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker
    from sqlalchemy.pool import StaticPool

    from pts2_api.database import Base
    from pts2_api.live_broadcast import live_broadcaster
    from pts2_api.live_state import live_state
    from pts2_api.models import DeviceUnit, PendingTransaction, Shift
    from pts2_api.routers import websocket as ws_mod

    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(engine)
    Session = sessionmaker(bind=engine)

    notified: list[tuple[str, int | None]] = []

    async def fake_notify(reason: str, pump_id: int | None = None) -> None:
        notified.append((reason, pump_id))

    monkeypatch.setattr(live_broadcaster, "notify_changed", fake_notify)
    monkeypatch.setattr(ws_mod, "_trigger_immediate_closure", lambda _app: None)

    with Session() as db:
        db.add(DeviceUnit(pump_id=1, native_unit="L"))
        db.add(Shift(shift_id="SH-WS-1", operator_name="Op", start_time="2026-12-24 06:00", end_time="", status="Active"))
        db.commit()

        fake_app = SimpleNamespace(state=SimpleNamespace(controller_id="CTRL-WS-1", pump_auth_shifts={1: "SH-WS-1"}))
        packet = {
            "Id": 55,
            "Type": "UploadPumpTransaction",
            "Data": {
                "Pump": 1,
                "Nozzle": 1,
                "Transaction": 777,
                "DateTime": "2026-12-24T14:30:00",
                "Volume": 10.0,
                "Amount": 7400.0,
                "Price": 740.0,
                "FuelGradeName": "Regular",
            },
        }
        resp = asyncio.run(ws_mod.handle_packet(packet, fake_app, db))
        assert resp is not None
        assert resp["Packets"][0]["Type"] == "UploadPumpTransaction"
        assert resp["Packets"][0]["Message"] == "OK"
        assert db.query(PendingTransaction).count() == 1

    snap = live_state.get_all_pumps(max_age_seconds=5.0)[1]
    assert snap["status_type"] == "PumpIdleStatus"
    assert snap["last_amount"] == 7400.0
    assert ("UploadPumpTransaction", 1) in notified


def test_upload_status_idle_with_nozzle_hung_does_not_use_last_nozzle(monkeypatch):
    import asyncio
    from pts2_api.live_broadcast import live_broadcaster
    from pts2_api.live_state import live_state
    from pts2_api.routers import websocket as ws_mod

    async def fake_notify(_reason: str, _pump_id: int | None = None) -> None:
        pass

    monkeypatch.setattr(live_broadcaster, "notify_changed", fake_notify)

    # Manguera colgada (NozzlesUp=0) con LastNozzles=1 debe guardarse como nozzle=0
    pkt_hung = {
        "Id": 10,
        "Type": "UploadStatus",
        "Data": {
            "Pumps": {
                "IdleStatus": {
                    "Ids": [1],
                    "NozzlesUp": [0],
                    "LastNozzles": [1],
                    "LastVolumes": [5.0],
                    "LastAmounts": [3700.0],
                    "LastTransactions": [101],
                    "LastPrices": [740.0],
                }
            }
        },
    }
    resp = asyncio.run(ws_mod.handle_packet(pkt_hung, SimpleNamespace(state=SimpleNamespace()), None))
    assert resp is not None
    assert live_state.get_all_pumps(max_age_seconds=5.0)[1]["nozzle"] == 0

    # Manguera levantada (NozzlesUp=2) debe guardarse como nozzle=2
    pkt_up = {
        "Id": 11,
        "Type": "UploadStatus",
        "Data": {
            "Pumps": {
                "IdleStatus": {
                    "Ids": [1],
                    "NozzlesUp": [2],
                    "LastNozzles": [1],
                }
            }
        },
    }
    asyncio.run(ws_mod.handle_packet(pkt_up, SimpleNamespace(state=SimpleNamespace()), None))
    assert live_state.get_all_pumps(max_age_seconds=5.0)[1]["nozzle"] == 2
