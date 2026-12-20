"""Probe and ATG measurement commands."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TYPE_CHECKING

from .models.probes import ProbeMeasurement

if TYPE_CHECKING:
    from .client import PTS2Client


class ProbesAPI:
    def __init__(self, client: "PTS2Client") -> None:
        self._client = client

    def get_measurements(self, probe_id: int) -> ProbeMeasurement:
        data = self._client.request_data("ProbeGetMeasurements", {"Probe": probe_id})
        return ProbeMeasurement.model_validate(data or {"Probe": probe_id})

    def get_all_measurements(self) -> list[ProbeMeasurement]:
        configuration = self._client.request_data("GetProbesConfiguration") or {}
        probes = configuration.get("Probes", [])
        measurements = []
        for probe in probes:
            probe_id = int(probe["Id"])
            if not 1 <= probe_id <= 20:
                continue
            try:
                measurements.append(self.get_measurements(probe_id))
            except Exception as exc:
                measurements.append(ProbeMeasurement.model_validate({"Probe": probe_id, "Status": "Error", "ReadError": str(exc)}))
        return measurements

    def get_tank_volume_for_height(self, tank_id: int, height: float) -> Any:
        from .exceptions import PTS2ValidationError
        if not 1 <= tank_id <= 20 or isinstance(height, bool) or height < 0 or int(height) != height:
            raise PTS2ValidationError("Probe must be 1..20 and Height a nonnegative integer in mm")
        return self._client.request_data("ProbeGetTankVolumeForHeight", {"Probe": tank_id, "Height": int(height)})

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
