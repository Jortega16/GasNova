"""Automatic operation contracts, using only an in-memory controller transport."""
import pytest
from pts2_sdk import PTS2Client
from pts2_sdk.exceptions import PTS2ProtocolError, PTS2ValidationError, PTS2PacketError, PTS2TimeoutError


class Controller:
    def __init__(self):
        self.sent = []
        self.data = {'Pump': 7, 'State': 'Off'}
        self.reject = False
        self.ignore = False
        self.timeout = False

    def post(self, payload):
        p = payload['Packets'][0]
        self.sent.append(p)
        if p['Type'] == 'PumpSetAutomaticOperation':
            if self.timeout:
                raise PTS2TimeoutError('uncertain write')
            if self.reject:
                r = dict(Id=p['Id'], Type=p['Type'], Error=True, Message='Denied', Code=1)
            else:
                if not self.ignore:
                    self.data = dict(p['Data'])
                r = dict(Id=p['Id'], Type=p['Type'], Message='OK')
        else:
            r = dict(Id=p['Id'], Type='PumpAutomaticOperation', Data=self.data)
        return {'Protocol': 'jsonPTS', 'Packets': [r]}


@pytest.fixture
def controller():
    transport = Controller()
    return PTS2Client(host='unused', transport=transport), transport


@pytest.mark.parametrize('state', ['On', 'Off'])
def test_read_inherits_optional_close_and_never_writes(controller, state):
    client, t = controller
    t.data['State'] = state
    result = client.pumps.get_automatic_operation(7)
    assert result.auto_close_transaction == state
    assert [p['Type'] for p in t.sent] == ['PumpGetAutomaticOperation']
    assert t.sent[0]['Data'] == {'Pump': 7}


@pytest.mark.parametrize('state,close', [('On','On'), ('On','Off'), ('Off','On'), ('Off','Off'), ('On',None)])
def test_set_verifies_both_independent_states(controller, state, close):
    client, t = controller
    result = client.pumps.set_automatic_operation(7, state, close)
    assert result.state == state and result.auto_close_transaction == (close or state)
    assert [p['Type'] for p in t.sent] == ['PumpSetAutomaticOperation', 'PumpGetAutomaticOperation']
    expected = {'Pump': 7, 'State': state}
    if close is not None: expected['AutoCloseTransaction'] = close
    assert t.sent[0]['Data'] == expected


@pytest.mark.parametrize('pump', [0, 101, True, 1.5, '7'])
def test_invalid_pump_never_reaches_transport(controller, pump):
    client, t = controller
    with pytest.raises(PTS2ValidationError): client.pumps.get_automatic_operation(pump)
    with pytest.raises(PTS2ValidationError): client.pumps.set_automatic_operation(pump, 'On')
    assert not t.sent


@pytest.mark.parametrize('data', [{'Pump': 8, 'State': 'On'}, {'Pump': 7}, {'Pump': 7, 'State': 'unknown'}, {'Pump': 7, 'State': 'Off', 'AutoCloseTransaction': None}])
def test_malformed_or_wrong_pump_is_not_a_valid_read(controller, data):
    client, t = controller
    t.data = data
    with pytest.raises(PTS2ProtocolError): client.pumps.get_automatic_operation(7)


def test_invalid_states_never_write(controller):
    client, t = controller
    for state, close in [('on', None), ('On', True)]:
        with pytest.raises(PTS2ValidationError): client.pumps.set_automatic_operation(7, state, close)
    assert not t.sent


def test_write_failure_never_retries_or_reports_success(controller):
    client, t = controller
    t.reject = True
    with pytest.raises(PTS2PacketError): client.pumps.set_automatic_operation(7, 'On')
    assert len(t.sent) == 1
    t.reject = False; t.timeout = True
    with pytest.raises(PTS2TimeoutError): client.pumps.set_automatic_operation(7, 'On')
    assert len(t.sent) == 2


def test_verification_mismatch(controller):
    client, t = controller
    t.ignore = True
    with pytest.raises(PTS2ProtocolError): client.pumps.set_automatic_operation(7, 'On')
    assert len(t.sent) == 2
