from datetime import datetime
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool
from pts2_api.database import Base, get_db
from pts2_api.models import DeviceUnit
from pts2_api.main import create_app
from pts2_api.dependencies import get_pts2_client
from pts2_api.security import create_session_token
from pts2_sdk import PTS2Client
from tests.test_last_saved_totals import SavedTransport, DATA

@pytest.fixture
def endpoint():
    engine = create_engine('sqlite:///:memory:', poolclass=StaticPool, connect_args={'check_same_thread': False})
    Base.metadata.create_all(engine)
    def session():
        with Session(engine) as db: yield db
    t = SavedTransport()
    app = create_app()
    app.dependency_overrides[get_db] = session
    app.dependency_overrides[get_pts2_client] = lambda: PTS2Client(host='unused', transport=t)
    app.state.auth_enabled = True
    app.state.api_token_secret = 'test'
    client = TestClient(app)
    client.headers['Authorization'] = 'Bearer ' + create_session_token('cashier', 'Cashier', 'test')
    yield client, t, engine
    engine.dispose()

@pytest.mark.parametrize('unit', ['L', 'galUS', None])
def test_native_units_and_values_are_preserved(endpoint, unit):
    client, t, engine = endpoint
    if unit:
        with Session(engine) as db:
            db.add(DeviceUnit(pump_id=7, native_unit=unit)); db.commit()
    r = client.get('/pumps/7/last-saved-totals')
    assert r.status_code == 200
    data = r.json()['data']
    assert data['Pump'] == 7 and data['Nozzles'] == DATA['Nozzles']
    assert data['native_unit'] == unit and data['source'] == 'PumpGetLastSavedTotals'
    assert datetime.fromisoformat(data['queried_at']).tzinfo is not None
    assert len(t.sent) == 1
    with Session(engine) as db:
        assert db.query(DeviceUnit).count() == (1 if unit else 0)

@pytest.mark.parametrize('pump', [0, 101])
def test_bounds(endpoint, pump):
    client, t, _ = endpoint
    assert client.get(f'/pumps/{pump}/last-saved-totals').status_code == 422
    assert not t.sent

def test_login_required(endpoint):
    client, t, _ = endpoint
    client.headers.pop('Authorization')
    assert client.get('/pumps/7/last-saved-totals').status_code == 401
    assert not t.sent

@pytest.mark.parametrize('error', ['disabled', 'timeout'])
def test_controller_failure_is_not_empty_success(endpoint, error):
    client, t, _ = endpoint
    t.error = error
    assert client.get('/pumps/7/last-saved-totals').status_code == 400
    assert len(t.sent) == 1
