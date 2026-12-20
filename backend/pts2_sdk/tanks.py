"""Tank configuration and calculation commands."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TYPE_CHECKING

from .models.tanks import TankConfiguration

if TYPE_CHECKING:
    from .client import PTS2Client


class TanksAPI:
    def __init__(self, client: "PTS2Client") -> None:
        self._client = client

    def get_tanks_configuration(self) -> list[TankConfiguration]:
        data = self._client.request_data("GetTanksConfiguration")
        records = self._extract_records(data, ("Tanks", "Configuration", "Records"))
        return [TankConfiguration.model_validate(record) for record in records]

    def set_tanks_configuration(self, configuration: Mapping[str, Any] | list[Mapping[str, Any]]) -> Any:
        if isinstance(configuration, list):
            data: Any = {"Tanks": configuration}
        else:
            data = dict(configuration)
        return self._client.request_data("SetTanksConfiguration", data)

    def get_tank_volume_for_height(self, tank_id: int, height: float) -> Any:
        from .exceptions import PTS2ValidationError
        if not 1 <= tank_id <= 20 or isinstance(height, bool) or height < 0 or int(height) != height:
            raise PTS2ValidationError("Probe must be 1..20 and Height a nonnegative integer in mm")
        return self._client.request_data("ProbeGetTankVolumeForHeight", {"Probe": tank_id, "Height": int(height)})

    def get_calibration_chart(self, tank_id: int) -> Any:
        from .exceptions import PTS2ProtocolError
        total = self._client.request_data("ProbeGetTankCalibrationChartTotalRecordsNumber", {"Probe": tank_id})["TotalNumber"]
        records = []
        while len(records) < total:
            count = min(100, total - len(records))
            data = self._client.request_data("ProbeGetTankCalibrationChartRecordsList", {"Probe": tank_id, "StartNumber": len(records) + 1, "TotalNumber": count})
            if isinstance(data, list):
                data = next((item for item in data if item.get("Probe") == tank_id), {})
            chunk = data.get("Records", [])
            if not chunk or len(chunk) > count:
                raise PTS2ProtocolError("Incomplete calibration chart response")
            records.extend(chunk)
        return records

    @staticmethod
    def _extract_records(data: Any, keys: tuple[str, ...]) -> list[Mapping[str, Any]]:
        if data is None:
            return []
        if isinstance(data, list):
            return [record if isinstance(record, Mapping) else {"Value": record} for record in data]
        if isinstance(data, Mapping):
            for key in keys:
                value = data.get(key)
                if isinstance(value, list):
                    return [record if isinstance(record, Mapping) else {"Value": record} for record in value]
            return [data]
        return [{"Value": data}]
