"""Pump control commands."""

from __future__ import annotations

import time
from collections.abc import Mapping
from typing import Any, TYPE_CHECKING

from .coordination import coordinated
from .exceptions import PTS2TimeoutError, PTS2ValidationError, PTS2ProtocolError
from .models.pumps import PumpLastSavedTotals, PumpAutomaticOperation, PumpStatus, PumpTotals, PumpTransaction

if TYPE_CHECKING:
    from .client import PTS2Client

PUMP_IDLE_STATUS = "PumpIdleStatus"
PUMP_FILLING_STATUS = "PumpFillingStatus"
PUMP_END_OF_TRANSACTION_STATUS = "PumpEndOfTransactionStatus"
PUMP_OFFLINE_STATUS = "PumpOfflineStatus"


class PumpsAPI:
    def __init__(self, client: "PTS2Client") -> None:
        self._client = client

    def get_status(self, pump_id: int) -> PumpStatus:
        packet = self._client.request("PumpGetStatus", {"Pump": pump_id})
        data = packet.data or {"Pump": pump_id}
        if isinstance(data, dict):
            data["Status"] = packet.type
        return PumpStatus.model_validate(data)

    def authorize(
        self,
        pump_id: int,
        nozzle: int | None = None,
        volume: float | None = None,
        amount: float | None = None,
        dose_type: str | None = None,
        dose: float | None = None,
        **extra: Any,
    ) -> Any:
        requested_presets = sum(value is not None for value in (volume, amount, dose))
        if requested_presets > 1:
            raise PTS2ValidationError("authorize accepts only one preset: volume, amount, or dose")
        data: dict[str, Any] = {"Pump": pump_id}
        if nozzle is not None:
            data["Nozzle"] = nozzle
        if volume is not None:
            data["Type"] = "Volume"
            data["Dose"] = volume
        if amount is not None:
            data["Type"] = "Amount"
            data["Dose"] = amount
        if dose is not None:
            if dose_type is None:
                raise PTS2ValidationError("dose_type is required when dose is provided")
            data["Type"] = dose_type
            data["Dose"] = dose
        data.update(extra)
        return self._client.request_data("PumpAuthorize", data)

    def authorize_volume(self, pump_id: int, nozzle: int, volume: float, **extra: Any) -> Any:
        return self.authorize(pump_id, nozzle=nozzle, volume=volume, **extra)

    def authorize_amount(self, pump_id: int, nozzle: int, amount: float, **extra: Any) -> Any:
        return self.authorize(pump_id, nozzle=nozzle, amount=amount, **extra)

    def authorize_free(self, pump_id: int, nozzle: int | None = None, **extra: Any) -> Any:
        if "Type" not in extra:
            extra["Type"] = "FullTank"
        return self.authorize(pump_id, nozzle=nozzle, **extra)

    def stop(self, pump_id: int) -> Any:
        return self._client.request_data("PumpStop", {"Pump": pump_id})

    def emergency_stop(self, pump_id: int) -> Any:
        return self._client.request_data("PumpEmergencyStop", {"Pump": pump_id})

    def emergency_stop_all(self) -> Any:
        return self.emergency_stop(0)

    def suspend(self, pump_id: int) -> Any:
        return self._client.request_data("PumpSuspend", {"Pump": pump_id})

    def resume(self, pump_id: int) -> Any:
        return self._client.request_data("PumpResume", {"Pump": pump_id})

    @coordinated
    def get_totals(
        self,
        pump_id: int,
        nozzle: int | None = None,
        fuel_grade_id: int | None = None,
        timeout: float = 3.0,
        poll_interval: float = 0.3,
    ) -> PumpTotals:
        """Requests total counters for a pump nozzle.

        Per the jsonPTS protocol, PumpGetTotals requires either "Nozzle" or
        "FuelGradeId" to identify which nozzle's totals are being requested,
        and only confirms that the controller accepted the request — the
        actual totals arrive asynchronously as a PumpTotals packet the next
        time PumpGetStatus is polled.
        """
        if nozzle is None and fuel_grade_id is None:
            nozzle = 1
        data: dict[str, Any] = {"Pump": pump_id}
        if nozzle is not None:
            data["Nozzle"] = nozzle
        if fuel_grade_id is not None:
            data["FuelGradeId"] = fuel_grade_id
        self._client.request("PumpGetTotals", data)
        deadline = time.monotonic() + timeout
        while True:
            packet = self._client.request("PumpGetStatus", {"Pump": pump_id})
            if (packet.type == "PumpTotals" and isinstance(packet.data, dict)
                    and packet.data.get("Pump") == pump_id
                    and (nozzle is None or packet.data.get("Nozzle") == nozzle)
                    and (nozzle is not None or fuel_grade_id is None or packet.data.get("FuelGradeId") == fuel_grade_id)):
                return PumpTotals.model_validate(packet.data or {"Pump": pump_id})
            if time.monotonic() >= deadline:
                raise PTS2TimeoutError(
                    f"Timed out waiting for pump {pump_id} to report totals"
                )
            time.sleep(poll_interval)

    @coordinated
    def get_prices(self, pump_id: int, timeout: float = 3.0, poll_interval: float = 0.3) -> Any:
        """Requests pump nozzle prices.

        Per the jsonPTS protocol, PumpGetPrices only confirms that the
        controller accepted the request ("OK") — it does not carry the
        prices themselves. The controller reports the actual values
        asynchronously as a PumpPrices packet the next time PumpGetStatus
        is polled, so we send the request and then poll for it.
        """
        self._client.request("PumpGetPrices", {"Pump": pump_id})
        deadline = time.monotonic() + timeout
        while True:
            packet = self._client.request("PumpGetStatus", {"Pump": pump_id})
            if packet.type == "PumpPrices" and isinstance(packet.data, dict) and packet.data.get("Pump") == pump_id:
                data = packet.data if isinstance(packet.data, dict) else {}
                return {"Pump": pump_id, "NozzlePrices": data.get("Prices")}
            if time.monotonic() >= deadline:
                raise PTS2TimeoutError(
                    f"Timed out waiting for pump {pump_id} to report prices"
                )
            time.sleep(poll_interval)

    def set_prices(self, pump_id: int, prices: Mapping[str, Any] | list[Any]) -> Any:
        import math
        if not isinstance(prices, list) or not 1 <= len(prices) <= 6 or any(isinstance(x, bool) or not isinstance(x, (int, float)) or not math.isfinite(x) or x < 0 for x in prices):
            raise PTS2ValidationError("Prices must be an array of 1..6 nonnegative numbers")
        return self._client.request_data("PumpSetPrices", {"Pump": pump_id, "Prices": prices})

    def get_transaction_information(self, pump_id: int) -> PumpTransaction:
        data = self._client.request_data("PumpGetTransactionInformation", {"Pump": pump_id})
        return PumpTransaction.model_validate(data or {"Pump": pump_id})

    def close_transaction(self, pump_id: int, transaction: int | None = None) -> Any:
        """Closes the pump's pending transaction.

        Per jsonPTS §124, PumpCloseTransaction requires "Transaction" to match
        the number reported in PumpEndOfTransactionStatus — a request with only
        "Pump" is missing a required field. If the caller doesn't already know
        the transaction number (e.g. it came from an UploadPumpTransaction
        payload), it's looked up via PumpGetStatus first.
        """
        if transaction is None:
            status = self.get_status(pump_id)
            transaction = status.transaction
        if isinstance(transaction, bool) or not isinstance(transaction, int) or not 1 <= transaction <= 65535:
            raise PTS2ValidationError("A valid Transaction is required to close a sale")
        data = {"Pump": pump_id, "Transaction": transaction}
        return self._client.request_data("PumpCloseTransaction", data)

    @coordinated
    def get_display_data(
        self, pump_id: int, timeout: float = 3.0, poll_interval: float = 0.3
    ) -> Any:
        """Requests pump display data (dispensed volume/amount).

        Per the jsonPTS protocol, PumpGetDisplayData only confirms that the
        controller accepted the request; the actual data arrives
        asynchronously as a PumpDisplayData packet the next time
        PumpGetStatus is polled.
        """
        self._client.request("PumpGetDisplayData", {"Pump": pump_id})
        deadline = time.monotonic() + timeout
        while True:
            packet = self._client.request("PumpGetStatus", {"Pump": pump_id})
            if packet.type == "PumpDisplayData" and isinstance(packet.data, dict) and packet.data.get("Pump") == pump_id:
                return packet.data
            if time.monotonic() >= deadline:
                raise PTS2TimeoutError(
                    f"Timed out waiting for pump {pump_id} to report display data"
                )
            time.sleep(poll_interval)

    def lock(self, pump_id: int) -> Any:
        return self._client.request_data("PumpLock", {"Pump": pump_id})

    def unlock(self, pump_id: int) -> Any:
        return self._client.request_data("PumpUnlock", {"Pump": pump_id})


    @staticmethod
    def _validate_pump_id(pump_id: int) -> None:
        if isinstance(pump_id, bool) or not isinstance(pump_id, int) or not 1 <= pump_id <= 100:
            raise PTS2ValidationError("Pump must be an integer in 1..100")

    def get_automatic_operation(self, pump_id: int) -> PumpAutomaticOperation:
        self._validate_pump_id(pump_id)
        packet = self._client.request("PumpGetAutomaticOperation", {"Pump": pump_id})
        if packet.type != "PumpAutomaticOperation":
            raise PTS2ProtocolError("Unexpected automatic operation response")
        try:
            result = PumpAutomaticOperation.model_validate(packet.data)
        except ValueError as exc:
            raise PTS2ProtocolError("Invalid automatic operation data") from exc
        if result.pump != pump_id:
            raise PTS2ProtocolError("Automatic operation response belongs to another pump")
        return result

    @coordinated
    def set_automatic_operation(self, pump_id: int, state: str, auto_close_transaction: str | None = None) -> PumpAutomaticOperation:
        """Set and read back settings. No retry after an ambiguous write failure.

        Omitting auto_close_transaction sets it to state, as defined by jsonPTS.
        This is permanent automatic operation, not a POS-disconnection watchdog.
        """
        self._validate_pump_id(pump_id)
        if state not in ("On", "Off") or (auto_close_transaction is not None and auto_close_transaction not in ("On", "Off")):
            raise PTS2ValidationError("Automatic states must be On or Off")
        data = {"Pump": pump_id, "State": state}
        if auto_close_transaction is not None:
            data["AutoCloseTransaction"] = auto_close_transaction
        self._client.request("PumpSetAutomaticOperation", data)
        result = self.get_automatic_operation(pump_id)
        if result.state != state or result.auto_close_transaction != (auto_close_transaction or state):
            raise PTS2ProtocolError("Automatic operation verification failed; read current settings before retrying")
        return result


    def get_last_saved_totals(self, pump_id: int) -> PumpLastSavedTotals:
        """Read all saved nozzle counters without polling the physical pump.

        Requires automatic totals readout configured on the controller. Values
        refresh after sales, reconnection and startup; this call does not enable
        readout, force refresh, or provide the timestamp of the measurement.
        """
        self._validate_pump_id(pump_id)
        packet = self._client.request("PumpGetLastSavedTotals", {"Pump": pump_id})
        if packet.type != "PumpLastSavedTotals":
            raise PTS2ProtocolError("Unexpected last saved totals response")
        try:
            result = PumpLastSavedTotals.model_validate(packet.data)
        except ValueError as exc:
            raise PTS2ProtocolError("Invalid last saved totals data") from exc
        if result.pump != pump_id:
            raise PTS2ProtocolError("Last saved totals response belongs to another pump")
        return result
