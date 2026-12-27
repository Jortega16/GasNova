"""Catálogo territorial de Costa Rica (Provincias, Cantones, Distritos).

Fuente: https://github.com/Santaval/lista-cantones-distritos-costa-rica
Almacenado localmente en ``pts2_api/data/cr_locations.json`` y poblado de forma
idempotente en PostgreSQL (tablas ``cr_provinces``, ``cr_cantons``,
``cr_districts``) para consultas rápidas y consistentes.
"""

from __future__ import annotations

import json
import logging
import re
import unicodedata
from functools import lru_cache
from pathlib import Path
from typing import Any, Optional

from sqlalchemy.orm import Session

from .models import CrCanton, CrDistrict, CrProvince

logger = logging.getLogger("pts2_api.cr_locations")

_SEED_PATH = Path(__file__).resolve().parent / "data" / "cr_locations.json"


def _norm_text(value: str) -> str:
    """Normaliza texto en minúsculas y sin acentos para comparaciones."""
    text = str(value or "").strip().lower()
    if not text:
        return ""
    decomposed = unicodedata.normalize("NFKD", text)
    stripped = "".join(ch for ch in decomposed if not unicodedata.combining(ch))
    return re.sub(r"\s+", " ", stripped).strip()


@lru_cache(maxsize=1)
def _load_seed_data() -> dict[str, Any]:
    with _SEED_PATH.open("r", encoding="utf-8") as fh:
        return json.load(fh)


def _serialize_province(row: CrProvince) -> dict[str, Any]:
    return {
        "id": row.id,
        "code": row.code,
        "name": row.name,
    }


def _serialize_canton(row: CrCanton) -> dict[str, Any]:
    return {
        "id": row.id,
        "province_id": row.province_id,
        "code": row.code,
        "name": row.name,
    }


def _serialize_district(row: CrDistrict) -> dict[str, Any]:
    return {
        "id": row.id,
        "canton_id": row.canton_id,
        "province_id": row.province_id,
        "code": row.code,
        "name": row.name,
    }


def seed_cr_locations_if_empty(db: Session) -> dict[str, int]:
    """Inserta de forma idempotente cualquier registro faltante del catálogo CR."""
    data = _load_seed_data()
    seed_provinces = data.get("provinces") or []
    seed_cantons = data.get("cantons") or []
    seed_districts = data.get("districts") or []

    existing_prov_ids = {r[0] for r in db.query(CrProvince.id).all()}
    existing_canton_ids = {r[0] for r in db.query(CrCanton.id).all()}
    existing_dist_ids = {r[0] for r in db.query(CrDistrict.id).all()}

    if (
        len(existing_prov_ids) >= len(seed_provinces)
        and len(existing_canton_ids) >= len(seed_cantons)
        and len(existing_dist_ids) >= len(seed_districts)
    ):
        return {"provinces": 0, "cantons": 0, "districts": 0}

    inserted_p = 0
    for item in seed_provinces:
        pid = int(item["id"])
        if pid in existing_prov_ids:
            continue
        db.add(CrProvince(id=pid, code=str(pid), name=str(item["nombre"]).strip()))
        inserted_p += 1

    if inserted_p:
        db.flush()

    inserted_c = 0
    for item in seed_cantons:
        cid = int(item["id"])
        if cid in existing_canton_ids:
            continue
        pid = int(item["provinciaId"])
        db.add(
            CrCanton(
                id=cid,
                province_id=pid,
                code=f"{cid % 100:02d}",
                name=str(item["nombre"]).strip(),
            )
        )
        inserted_c += 1

    if inserted_c:
        db.flush()

    inserted_d = 0
    for item in seed_districts:
        did = int(item["id"])
        if did in existing_dist_ids:
            continue
        cid = int(item["cantonId"])
        pid = cid // 100
        db.add(
            CrDistrict(
                id=did,
                canton_id=cid,
                province_id=pid,
                code=f"{did % 100:02d}",
                name=str(item["nombre"]).strip(),
            )
        )
        inserted_d += 1

    if inserted_p or inserted_c or inserted_d:
        db.commit()
        logger.info(
            "Catálogo CR sincronizado: +%d provincias, +%d cantones, +%d distritos",
            inserted_p,
            inserted_c,
            inserted_d,
        )

    return {"provinces": inserted_p, "cantons": inserted_c, "districts": inserted_d}


def get_cr_locations_tree(db: Session) -> dict[str, Any]:
    seed_cr_locations_if_empty(db)
    provinces = db.query(CrProvince).order_by(CrProvince.id.asc()).all()
    cantons = db.query(CrCanton).order_by(CrCanton.id.asc()).all()
    districts = db.query(CrDistrict).order_by(CrDistrict.id.asc()).all()
    return {
        "provinces": [_serialize_province(p) for p in provinces],
        "cantons": [_serialize_canton(c) for c in cantons],
        "districts": [_serialize_district(d) for d in districts],
    }


def list_cr_provinces(db: Session) -> list[dict[str, Any]]:
    seed_cr_locations_if_empty(db)
    rows = db.query(CrProvince).order_by(CrProvince.id.asc()).all()
    return [_serialize_province(r) for r in rows]


def list_cr_cantons(
    db: Session,
    *,
    province_id: Optional[int] = None,
    province_code: Optional[str] = None,
) -> list[dict[str, Any]]:
    seed_cr_locations_if_empty(db)
    q = db.query(CrCanton)
    if province_id is not None:
        q = q.filter(CrCanton.province_id == int(province_id))
    elif province_code:
        clean = str(province_code).strip().lstrip("0")
        if clean.isdigit():
            q = q.filter(CrCanton.province_id == int(clean))
        else:
            return []
    rows = q.order_by(CrCanton.id.asc()).all()
    return [_serialize_canton(r) for r in rows]


def list_cr_districts(
    db: Session,
    *,
    canton_id: Optional[int] = None,
    province_code: Optional[str] = None,
    canton_code: Optional[str] = None,
) -> list[dict[str, Any]]:
    seed_cr_locations_if_empty(db)
    q = db.query(CrDistrict)
    if canton_id is not None:
        q = q.filter(CrDistrict.canton_id == int(canton_id))
    elif province_code and canton_code:
        clean_p = str(province_code).strip().lstrip("0")
        clean_c = str(canton_code).strip()
        if clean_p.isdigit() and clean_c.isdigit():
            q = q.filter(
                CrDistrict.province_id == int(clean_p),
                CrDistrict.code == f"{int(clean_c):02d}",
            )
        else:
            return []
    elif canton_code:
        clean_c = str(canton_code).strip()
        if clean_c.isdigit():
            q = q.filter(CrDistrict.code == f"{int(clean_c):02d}")
        else:
            return []
    rows = q.order_by(CrDistrict.id.asc()).all()
    return [_serialize_district(r) for r in rows]


def format_cr_address(
    province_name: str = "",
    canton_name: str = "",
    district_name: str = "",
    otras_senas: str = "",
) -> str:
    """Construye una dirección legible para Costa Rica sin duplicar nombres."""
    p = str(province_name or "").strip()
    c = str(canton_name or "").strip()
    d = str(district_name or "").strip()
    s = str(otras_senas or "").strip()

    parts = [part for part in (p, c, d) if part]
    if s:
        existing_norms = {_norm_text(part) for part in parts}
        if _norm_text(s) not in existing_norms:
            parts.append(s)
    return ", ".join(parts)


def _find_province(db: Session, token: str) -> Optional[CrProvince]:
    clean = str(token or "").strip()
    if not clean:
        return None
    if clean.isdigit():
        pid = int(clean)
        if 1 <= pid <= 7:
            return db.query(CrProvince).filter(CrProvince.id == pid).first()
        return None
    norm = _norm_text(clean)
    for row in db.query(CrProvince).all():
        if _norm_text(row.name) == norm:
            return row
    return None


def _find_canton(db: Session, province: CrProvince, token: str) -> Optional[CrCanton]:
    clean = str(token or "").strip()
    if not clean:
        return None
    if clean.isdigit():
        code_int = int(clean)
        # Soporta tanto "08" / "8" como el id completo "308"
        if code_int >= 100:
            row = db.query(CrCanton).filter(
                CrCanton.id == code_int,
                CrCanton.province_id == province.id,
            ).first()
            if row:
                return row
        return db.query(CrCanton).filter(
            CrCanton.province_id == province.id,
            CrCanton.code == f"{code_int:02d}",
        ).first()
    norm = _norm_text(clean)
    for row in db.query(CrCanton).filter(CrCanton.province_id == province.id).all():
        if _norm_text(row.name) == norm:
            return row
    return None


def _find_district(db: Session, canton: CrCanton, token: str) -> Optional[CrDistrict]:
    clean = str(token or "").strip()
    if not clean:
        return None
    if clean.isdigit():
        code_int = int(clean)
        # Soporta tanto "02" / "2" como el id completo "30802"
        if code_int >= 10000:
            row = db.query(CrDistrict).filter(
                CrDistrict.id == code_int,
                CrDistrict.canton_id == canton.id,
            ).first()
            if row:
                return row
        return db.query(CrDistrict).filter(
            CrDistrict.canton_id == canton.id,
            CrDistrict.code == f"{code_int:02d}",
        ).first()
    norm = _norm_text(clean)
    for row in db.query(CrDistrict).filter(CrDistrict.canton_id == canton.id).all():
        if _norm_text(row.name) == norm:
            return row
    return None


def _clean_otras_senas(
    otras_senas: str,
    province_name: str = "",
    canton_name: str = "",
    district_name: str = "",
) -> str:
    clean = str(otras_senas or "").strip()
    if not clean:
        return ""
    dup_norms = {_norm_text(x) for x in (province_name, canton_name, district_name) if x}
    if _norm_text(clean) in dup_norms:
        return ""
    return clean


def parse_cr_address(
    raw_address: str,
    db: Session,
    *,
    province: str = "",
    canton: str = "",
    district: str = "",
    otras_senas: str = "",
) -> dict[str, Any]:
    """Parsea una dirección CR (incluyendo el formato crudo ``'Cartago, 02, 08, 3'``)."""
    seed_cr_locations_if_empty(db)

    prov_row: Optional[CrProvince] = None
    cant_row: Optional[CrCanton] = None
    dist_row: Optional[CrDistrict] = None
    resolved_senas = str(otras_senas or "").strip()

    # 1. Priorizar campos explícitos (código o nombre) si vienen presentes
    if province:
        prov_row = _find_province(db, province)
        if prov_row and canton:
            cant_row = _find_canton(db, prov_row, canton)
            if cant_row and district:
                dist_row = _find_district(db, cant_row, district)

    raw_clean = str(raw_address or "").strip()
    tokens = [t.strip() for t in raw_clean.split(",") if t.strip()] if raw_clean else []

    # 2. Detectar formato crudo de FacturacionOrba /cnx/customers/lookup:
    #    "[otras_senas], DD, CC, P" (ej. "Cartago, 02, 08, 3")
    if prov_row is None and len(tokens) >= 3:
        last_d, last_c, last_p = tokens[-3], tokens[-2], tokens[-1]
        if (
            last_p.isdigit()
            and 1 <= int(last_p) <= 7
            and last_c.isdigit()
            and 1 <= len(last_c) <= 2
            and last_d.isdigit()
            and 1 <= len(last_d) <= 2
        ):
            p_cand = _find_province(db, last_p)
            c_cand = _find_canton(db, p_cand, last_c) if p_cand else None
            d_cand = _find_district(db, c_cand, last_d) if c_cand else None
            if p_cand is not None:
                prov_row = p_cand
                cant_row = c_cand
                dist_row = d_cand
                if not resolved_senas:
                    resolved_senas = ", ".join(tokens[:-3]).strip()

    # 3. Intentar formato legible "Provincia, Cantón, Distrito[, Otras señas]"
    if prov_row is None and len(tokens) >= 1:
        p_cand = _find_province(db, tokens[0])
        if p_cand is not None:
            prov_row = p_cand
            consumed = 1
            if len(tokens) >= 2:
                c_cand = _find_canton(db, p_cand, tokens[1])
                if c_cand is not None:
                    cant_row = c_cand
                    consumed = 2
                    if len(tokens) >= 3:
                        d_cand = _find_district(db, c_cand, tokens[2])
                        if d_cand is not None:
                            dist_row = d_cand
                            consumed = 3
            if not resolved_senas and len(tokens) > consumed:
                resolved_senas = ", ".join(tokens[consumed:]).strip()

    # 4. Si tampoco se resolvió por tokens, conservar raw_address como otras_senas
    if prov_row is None and not resolved_senas and raw_clean:
        resolved_senas = raw_clean

    p_name = prov_row.name if prov_row else ""
    c_name = cant_row.name if cant_row else ""
    d_name = dist_row.name if dist_row else ""

    if prov_row is not None:
        resolved_senas = _clean_otras_senas(resolved_senas, p_name, c_name, d_name)
        formatted = format_cr_address(p_name, c_name, d_name, resolved_senas)
    else:
        formatted = resolved_senas

    return {
        "province_id": prov_row.id if prov_row else None,
        "province_code": prov_row.code if prov_row else "",
        "province_name": p_name,
        "canton_id": cant_row.id if cant_row else None,
        "canton_code": cant_row.code if cant_row else "",
        "canton_name": c_name,
        "district_id": dist_row.id if dist_row else None,
        "district_code": dist_row.code if dist_row else "",
        "district_name": d_name,
        "otras_senas": resolved_senas,
        "formatted_address": formatted,
    }
