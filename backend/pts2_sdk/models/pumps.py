"""Pump-related models."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import AliasChoices, Field, model_validator

from .packets import JsonPTSModel


class PumpStatus(JsonPTSModel):
    pump: int | None = Field(default=None, validation_alias=AliasChoices("Pump", "PumpId", "PumpID"))
    status: str | None = Field(default=None, validation_alias=AliasChoices("Status", "State"))
    nozzle: int | None = Field(default=None, validation_alias=AliasChoices("Nozzle", "NozzleId"))
    transaction: int | str | None = Field(default=None, validation_alias=AliasChoices("Transaction", "TransactionId"))
    volume: float | None = Field(default=None, validation_alias=AliasChoices("Volume", "Quantity"))
    amount: float | None = Field(default=None, validation_alias=AliasChoices("Amount", "Money"))
    price: float | None = Field(default=None, validation_alias=AliasChoices("Price", "UnitPrice"))


class PumpTotals(JsonPTSModel):
    pump: int | None = Field(default=None, validation_alias=AliasChoices("Pump", "PumpId", "PumpID"))
    nozzle: int | None = Field(default=None, validation_alias=AliasChoices("Nozzle", "NozzleId"))
    volume: float | None = Field(
        default=None,
        validation_alias=AliasChoices("Volume", "TotalVolume", "Quantity"),
    )
    amount: float | None = Field(
        default=None,
        validation_alias=AliasChoices("Amount", "TotalAmount", "Money"),
    )
    totals: Any | None = Field(default=None, validation_alias=AliasChoices("Totals", "Totalizers", "Counters"))


class PumpTransaction(JsonPTSModel):
    pump: int | None = Field(default=None, validation_alias=AliasChoices("Pump", "PumpId", "PumpID"))
    transaction: int | str | None = Field(default=None, validation_alias=AliasChoices("Transaction", "TransactionId", "Id"))
    nozzle: int | None = Field(default=None, validation_alias=AliasChoices("Nozzle", "NozzleId"))
    product: int | str | None = Field(default=None, validation_alias=AliasChoices("Product", "FuelGrade", "FuelGradeId"))
    volume: float | None = Field(default=None, validation_alias=AliasChoices("Volume", "Quantity"))
    amount: float | None = Field(default=None, validation_alias=AliasChoices("Amount", "Money"))
    price: float | None = Field(default=None, validation_alias=AliasChoices("Price", "UnitPrice"))
    date_time: str | None = Field(default=None, validation_alias=AliasChoices("DateTime", "Timestamp"))


class PumpAutomaticOperation(JsonPTSModel):
    """Effective automatic settings; omitted close state inherits State (jsonPTS)."""
    pump: int = Field(alias="Pump", ge=1, le=100, strict=True)
    state: Literal["On", "Off"] = Field(alias="State")
    auto_close_transaction: Literal["On", "Off"] = Field(alias="AutoCloseTransaction")

    @model_validator(mode="before")
    @classmethod
    def inherit_close_state(cls, data):
        if isinstance(data, dict) and "AutoCloseTransaction" not in data and "auto_close_transaction" not in data:
            data = dict(data, AutoCloseTransaction=data.get("State", data.get("state")))
        return data


class SavedNozzleTotals(JsonPTSModel):
    nozzle: int = Field(alias="Nozzle", ge=1, le=6, strict=True)
    fuel_grade_id: int | None = Field(default=None, alias="FuelGradeId", ge=1, le=20, strict=True)
    fuel_grade_name: str | None = Field(default=None, alias="FuelGradeName")
    volume: float = Field(alias="Volume", ge=0, allow_inf_nan=False, strict=True)
    amount: float = Field(alias="Amount", ge=0, allow_inf_nan=False, strict=True)


class PumpLastSavedTotals(JsonPTSModel):
    """Controller memory snapshot, in native units; no measurement timestamp is supplied."""
    pump: int = Field(alias="Pump", ge=1, le=100, strict=True)
    nozzles: list[SavedNozzleTotals] = Field(alias="Nozzles", max_length=6)

    @model_validator(mode="after")
    def unique_nozzles(self):
        if len({n.nozzle for n in self.nozzles}) != len(self.nozzles):
            raise ValueError("Duplicate nozzle totals")
        return self
