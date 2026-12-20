"""Saved totals are an immediate, read-only jsonPTS operation."""
from copy import deepcopy
import pytest
from pts2_sdk import PTS2Client
from pts2_sdk.exceptions import PTS2ProtocolError, PTS2ValidationError, PTS2PacketError, PTS2TimeoutError

DATA = {'Pump': 7, 'Nozzles': [
    {'Nozzle': 1, 'FuelGradeId': 2, 'FuelGradeName': 'Diesel', 'Volume': 123456.789, 'Amount': 987654.321},
    {'Nozzle': 3, 'Volume': 0, 'Amount': 0},
]}

class SavedTransport:
    def __init__(self):
        self.sent = []
        self.data = deepcopy(DATA)
        self.kind = 'PumpLastSavedTotals'
        self.error = None

    def post(self, payload):
        self.sent.append(payload)
        p = payload['Packets'][0]
        if self.error == 'timeout': raise PTS2TimeoutError('offline')
        response = {'Id': p['Id'], 'Type': self.kind, 'Data': self.data}
        if self.error: response.update(Error=True, Code=1, Message='Not available')
        return {'Protocol': 'jsonPTS', 'Packets': [response]}

@pytest.fixture
def controller():
    t = SavedTransport()
    return PTS2Client(host='unused', transport=t), t

def test_all_nozzles_single_request_and_optional_grade(controller):
    client, t = controller
    result = client.pumps.get_last_saved_totals(7)
    assert result.to_dict() == DATA
    assert len(t.sent) == 1
    assert t.sent[0]['Packets'][0]['Type'] == 'PumpGetLastSavedTotals'
    assert t.sent[0]['Packets'][0]['Data'] == {'Pump': 7}

@pytest.mark.parametrize('pump', [0, 101, True, 1.2, '7'])
def test_invalid_id_never_calls_transport(controller, pump):
    client, t = controller
    with pytest.raises(PTS2ValidationError): client.pumps.get_last_saved_totals(pump)
    assert t.sent == []

@pytest.mark.parametrize('data', [
    {'Pump': 8, 'Nozzles': []}, {'Pump': 7},
    {'Pump': 7, 'Nozzles': [{'Nozzle': 1, 'Volume': 10}]},
    {'Pump': 7, 'Nozzles': [{'Nozzle': 0, 'Volume': 1, 'Amount': 2}]},
    {'Pump': 7, 'Nozzles': [{'Nozzle': 1, 'Volume': -1, 'Amount': 2}]},
    {'Pump': 7, 'Nozzles': [{'Nozzle': 1, 'Volume': float('nan'), 'Amount': 2}]},
    {'Pump': 7, 'Nozzles': [{'Nozzle': 1, 'Volume': 1, 'Amount': float('inf')}]},
    {'Pump': 7, 'Nozzles': [{'Nozzle': 1, 'Volume': True, 'Amount': 2}]},
    {'Pump': 7, 'Nozzles': [{'Nozzle': 1, 'Volume': 1, 'Amount': 2}]*2},
])
def test_bad_response_does_not_invent_totals(controller, data):
    client, t = controller
    t.data = data
    with pytest.raises(PTS2ProtocolError): client.pumps.get_last_saved_totals(7)
    assert len(t.sent) == 1

def test_empty_response_is_empty_not_zero(controller):
    client, t = controller
    t.data = {'Pump': 7, 'Nozzles': []}
    assert client.pumps.get_last_saved_totals(7).nozzles == []

def test_wrong_type_rejected(controller):
    client, t = controller
    t.kind = 'PumpTotals'
    with pytest.raises(PTS2ProtocolError): client.pumps.get_last_saved_totals(7)

@pytest.mark.parametrize('error,expected', [('disabled', PTS2PacketError), ('timeout', PTS2TimeoutError)])
def test_failures_do_not_poll_or_configure(controller, error, expected):
    client, t = controller
    t.error = error
    with pytest.raises(expected): client.pumps.get_last_saved_totals(7)
    assert len(t.sent) == 1
