import pytest
from fastapi.testclient import TestClient
from pts2_api.main import create_app
from pts2_api.dependencies import get_pts2_client
from pts2_api.security import create_session_token
from pts2_sdk import PTS2Client
from tests.test_automatic_operation import Controller


@pytest.fixture
def api_client():
    app = create_app()
    t = Controller()
    app.dependency_overrides[get_pts2_client] = lambda: PTS2Client(host='unused', transport=t)
    app.state.auth_enabled = True
    app.state.api_token_secret = 'test-secret'
    return TestClient(app), t


def headers(role):
    return {'Authorization': 'Bearer ' + create_session_token('test', role, 'test-secret')}


def test_get_is_read_only(api_client):
    client, t = api_client
    r = client.get('/configuration/pumps/7/automatic-operation', headers=headers('Cashier'))
    assert r.status_code == 200
    assert r.json()['data'] == {'Pump': 7, 'State': 'Off', 'AutoCloseTransaction': 'Off'}
    assert len(t.sent) == 1 and t.sent[0]['Type'] == 'PumpGetAutomaticOperation'


@pytest.mark.parametrize('role', ['Admin', 'Manager'])
def test_put_verified_and_authorized(api_client, role):
    client, t = api_client
    r = client.put('/configuration/pumps/7/automatic-operation', headers=headers(role), json={'state':'Off', 'auto_close_transaction':'On'})
    assert r.status_code == 200
    assert r.json()['data']['AutoCloseTransaction'] == 'On'
    assert len(t.sent) == 2


@pytest.mark.parametrize('role,code', [(None,401), ('Cashier',403)])
def test_put_denied_without_transport_calls(api_client, role, code):
    client, t = api_client
    r = client.put('/configuration/pumps/7/automatic-operation', headers=headers(role) if role else {}, json={'state':'On', 'auto_close_transaction':'On'})
    assert r.status_code == code and not t.sent


@pytest.mark.parametrize('pump,body', [(0, {'state':'On','auto_close_transaction':'On'}), (101, {'state':'On','auto_close_transaction':'On'}), (7, {'state':'On'}), (7, {'state':True,'auto_close_transaction':'On'}), (7, {'state':'On','auto_close_transaction':'On','extra':1})])
def test_invalid_api_input_does_not_write(api_client, pump, body):
    client, t = api_client
    assert client.put(f'/configuration/pumps/{pump}/automatic-operation', headers=headers('Admin'), json=body).status_code == 422
    assert not t.sent


def test_mismatch_is_not_success(api_client):
    client, t = api_client
    t.ignore = True
    r = client.put('/configuration/pumps/7/automatic-operation', headers=headers('Admin'), json={'state':'On','auto_close_transaction':'On'})
    assert r.status_code == 400
    assert 'verification failed' in r.json()['error']
