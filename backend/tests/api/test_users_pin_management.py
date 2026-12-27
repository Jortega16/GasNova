"""Tests para gestión de contraseñas (PIN) y cambio obligatorio al ingresar."""

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from pts2_api.database import Base, get_db
from pts2_api import models  # noqa: F401
from pts2_api.main import create_app
from pts2_api.dependencies import get_pts2_client
from pts2_api.routers.users import seed_initial_users_if_empty
from tests.api.test_api import FakeClient


@pytest.fixture(name="pin_client")
def pin_client_fixture():
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    TestingSession = sessionmaker(autocommit=False, autoflush=False, bind=engine)

    session = TestingSession()
    try:
        seed_initial_users_if_empty(session)
    finally:
        session.close()

    def _get_db():
        db = TestingSession()
        try:
            yield db
        finally:
            db.close()

    app = create_app()
    app.dependency_overrides[get_db] = _get_db
    app.dependency_overrides[get_pts2_client] = lambda: FakeClient()
    app.state.auth_enabled = True
    app.state.api_token_secret = "secret-pin-tests"

    return TestClient(app)


def _login(client: TestClient, username: str, pin: str):
    resp = client.post("/users/login", json={"username": username, "pin": pin})
    return resp


def test_default_users_have_must_change_pin_false(pin_client):
    resp = pin_client.get("/users")
    assert resp.status_code == 200
    users = resp.json()["data"]
    assert len(users) >= 4
    assert all(u["must_change_pin"] is False for u in users)


def test_create_user_with_must_change_pin_and_login_flag(pin_client):
    admin_login = _login(pin_client, "admin", "1234")
    assert admin_login.status_code == 200
    admin_headers = {"Authorization": f"Bearer {admin_login.json()['data']['token']}"}

    # Por defecto (sin enviar el campo) debe ser False
    c1 = pin_client.post(
        "/users",
        headers=admin_headers,
        json={"username": "op1", "name": "Operador Uno", "role": "Operator", "pin": "2222"},
    )
    assert c1.status_code == 200
    assert c1.json()["data"]["must_change_pin"] is False

    # Explícitamente True
    c2 = pin_client.post(
        "/users",
        headers=admin_headers,
        json={
            "username": "op2",
            "name": "Operador Dos",
            "role": "Operator",
            "pin": "3333",
            "must_change_pin": True,
        },
    )
    assert c2.status_code == 200
    assert c2.json()["data"]["must_change_pin"] is True

    # GET /users y POST /users/login reflejan must_change_pin=True
    users_list = pin_client.get("/users").json()["data"]
    op2_row = next(u for u in users_list if u["username"] == "op2")
    assert op2_row["must_change_pin"] is True

    login_op2 = _login(pin_client, "op2", "3333")
    assert login_op2.status_code == 200
    assert login_op2.json()["data"]["must_change_pin"] is True


def test_update_user_and_toggle_must_change_pin(pin_client):
    admin_token = _login(pin_client, "admin", "1234").json()["data"]["token"]
    headers = {"Authorization": f"Bearer {admin_token}"}

    # Activar must_change_pin en carlos (U-04) sin tocar su PIN
    resp = pin_client.put("/users/U-04", headers=headers, json={"must_change_pin": True, "name": "Carlos Mod"})
    assert resp.status_code == 200
    assert resp.json()["data"]["must_change_pin"] is True
    assert resp.json()["data"]["name"] == "Carlos Mod"

    # Su PIN original (1111) sigue funcionando y devuelve must_change_pin=True
    login_resp = _login(pin_client, "carlos", "1111")
    assert login_resp.status_code == 200
    assert login_resp.json()["data"]["must_change_pin"] is True

    # Actualizar PIN opcionalmente via PUT
    resp2 = pin_client.put("/users/U-04", headers=headers, json={"pin": "4444", "must_change_pin": False})
    assert resp2.status_code == 200
    assert resp2.json()["data"]["must_change_pin"] is False
    assert _login(pin_client, "carlos", "1111").status_code == 401
    assert _login(pin_client, "carlos", "4444").status_code == 200


def test_admin_change_pin_endpoint(pin_client):
    admin_token = _login(pin_client, "admin", "1234").json()["data"]["token"]
    headers = {"Authorization": f"Bearer {admin_token}"}

    # Reset con must_change_pin=True
    r1 = pin_client.post(
        "/users/U-04/change-pin",
        headers=headers,
        json={"new_pin": "6789", "must_change_pin": True},
    )
    assert r1.status_code == 200
    assert r1.json()["data"]["must_change_pin"] is True
    assert _login(pin_client, "carlos", "1111").status_code == 401

    login_new = _login(pin_client, "carlos", "6789")
    assert login_new.status_code == 200
    assert login_new.json()["data"]["must_change_pin"] is True

    # Reset sin must_change_pin (default False)
    r2 = pin_client.post(
        "/users/U-04/change-pin",
        headers=headers,
        json={"new_pin": "9876"},
    )
    assert r2.status_code == 200
    assert r2.json()["data"]["must_change_pin"] is False
    login_final = _login(pin_client, "carlos", "9876")
    assert login_final.status_code == 200
    assert login_final.json()["data"]["must_change_pin"] is False


def test_operator_cannot_manage_users_or_pins(pin_client):
    op_token = _login(pin_client, "carlos", "1111").json()["data"]["token"]
    headers = {"Authorization": f"Bearer {op_token}"}

    assert pin_client.post(
        "/users",
        headers=headers,
        json={"username": "hacker", "name": "No", "role": "Admin", "pin": "0000"},
    ).status_code == 403
    assert pin_client.put("/users/U-01", headers=headers, json={"must_change_pin": True}).status_code == 403
    assert pin_client.post("/users/U-01/change-pin", headers=headers, json={"new_pin": "9999"}).status_code == 403
    assert pin_client.delete("/users/U-03", headers=headers).status_code == 403


def test_self_change_pin_flow(pin_client):
    admin_token = _login(pin_client, "admin", "1234").json()["data"]["token"]
    admin_headers = {"Authorization": f"Bearer {admin_token}"}

    # Admin exige cambio al próximo ingreso para carlos (U-04)
    pin_client.post(
        "/users/U-04/change-pin",
        headers=admin_headers,
        json={"new_pin": "1212", "must_change_pin": True},
    )

    op_login = _login(pin_client, "carlos", "1212")
    assert op_login.status_code == 200
    assert op_login.json()["data"]["must_change_pin"] is True
    op_headers = {"Authorization": f"Bearer {op_login.json()['data']['token']}"}

    # PIN actual incorrecto → 400 (no 401 para no cerrar sesión)
    wrong = pin_client.post(
        "/users/me/change-pin",
        headers=op_headers,
        json={"current_pin": "9999", "new_pin": "3434"},
    )
    assert wrong.status_code == 400

    # Mismo PIN → 400
    same = pin_client.post(
        "/users/me/change-pin",
        headers=op_headers,
        json={"current_pin": "1212", "new_pin": "1212"},
    )
    assert same.status_code == 400

    # Cambio exitoso → limpia must_change_pin y emite nuevo token válido
    ok = pin_client.post(
        "/users/me/change-pin",
        headers=op_headers,
        json={"current_pin": "1212", "new_pin": "4321"},
    )
    assert ok.status_code == 200
    data = ok.json()["data"]
    assert data["must_change_pin"] is False
    assert data["token"]

    # Nuevo token funciona
    assert pin_client.get("/settings", headers={"Authorization": f"Bearer {data['token']}"}).status_code == 200
    # PIN viejo inválido, nuevo válido con must_change_pin=False
    assert _login(pin_client, "carlos", "1212").status_code == 401
    final_login = _login(pin_client, "carlos", "4321")
    assert final_login.status_code == 200
    assert final_login.json()["data"]["must_change_pin"] is False
