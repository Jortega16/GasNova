"""Configuration commands for PTS-2."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TYPE_CHECKING

from .models.configuration import ConfigurationIdentifier, ParameterValue, RemoteServerConfiguration

if TYPE_CHECKING:
    from .client import PTS2Client


class ConfigurationAPI:
    def __init__(self, client: "PTS2Client") -> None:
        self._client = client

    def get_datetime(self) -> Any:
        return self._client.get_datetime()

    def set_datetime(self, value: Any = None) -> Any:
        return self._client.set_datetime(value)

    def get_network_settings(self) -> Any:
        return self._client.get_network_settings()

    def set_network_settings(self, settings: Mapping[str, Any]) -> Any:
        return self._client.set_network_settings(settings)

    def get_configuration_identifier(self) -> ConfigurationIdentifier:
        data = self._client.request_data("GetConfigurationIdentifier")
        return ConfigurationIdentifier.model_validate(data or {})

    def backup_configuration(self, restore_on_startup: bool = False) -> Any:
        return self._client.request_data("BackupConfiguration", {"RestoreConfigurationOnStartup": restore_on_startup})

    def restore_configuration(self) -> Any:
        """Restore Config.js from the controller SD card."""
        return self._client.request_data("RestoreConfiguration")

    def get_remote_server_configuration(self) -> RemoteServerConfiguration:
        data = self._client.request_data("GetRemoteServerConfiguration")
        return RemoteServerConfiguration.model_validate(data or {})

    def set_remote_server_configuration(self, configuration: Mapping[str, Any] | RemoteServerConfiguration) -> Any:
        data = configuration.to_dict() if isinstance(configuration, RemoteServerConfiguration) else dict(configuration)
        return self._client.request_data("SetRemoteServerConfiguration", data)

    @staticmethod
    def _parameter_data(device: str, address: int, number: int | None = None) -> dict:
        from .exceptions import PTS2ValidationError
        if device not in {"PTS", "Pump", "Probe", "Reader", "PriceBoard"} or not 1 <= address <= 9999:
            raise PTS2ValidationError("device and address are required jsonPTS fields")
        data = {"Device": device, "Address": address}
        if device != "PTS":
            if number is None or not 1 <= number <= 99:
                raise PTS2ValidationError("number must be 1..99 for peripheral parameters")
            data["Number"] = number
        return data

    def get_parameter(self, *, device: str, address: int, number: int | None = None) -> ParameterValue:
        data = self._client.request_data("GetParameter", self._parameter_data(device, address, number))
        return ParameterValue.model_validate(data)

    def set_parameter(self, *, device: str, address: int, value: str, number: int | None = None, mask: str | None = None) -> Any:
        import re
        from .exceptions import PTS2ValidationError
        data = self._parameter_data(device, address, number)
        for key, item in (("Value", value), ("Mask", mask)):
            if item is not None:
                if not isinstance(item, str) or not re.fullmatch(r"[0-9a-fA-F]{1,8}", item):
                    raise PTS2ValidationError(f"{key} must contain 1..8 hexadecimal digits")
                data[key] = item
        return self._client.request_data("SetParameter", data)
