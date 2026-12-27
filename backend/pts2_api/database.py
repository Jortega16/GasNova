"""Database configuration and session management.

NOTE: For production schema migrations, use Alembic:
    alembic init migrations
    alembic revision --autogenerate -m "migration message"
    alembic upgrade head
"""

from __future__ import annotations

import os
from typing import Generator

from dotenv import load_dotenv
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.orm import declarative_base, sessionmaker, Session

load_dotenv()

DATABASE_URL = os.getenv(
    "DATABASE_URL",
    "postgresql://gasnova:gasnova_secret@postgres:5432/gasnovalocal",
)

engine = create_engine(
    DATABASE_URL,
    echo=False,
    pool_pre_ping=True,
    **({} if DATABASE_URL.startswith("sqlite:") else {"pool_size": 10, "max_overflow": 20}),
)

SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)

Base = declarative_base()


def get_db() -> Generator[Session, None, None]:
    """FastAPI dependency that provides a database session."""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def init_db() -> None:
    """Create all database tables and apply safe additive columns.

    For existing databases, use Alembic migrations for complex changes.
    """
    Base.metadata.create_all(bind=engine)
    try:
        inspector = inspect(engine)
        if inspector.has_table("fiscal_documents"):
            cols = {c["name"] for c in inspector.get_columns("fiscal_documents")}
            stmts: list[str] = []
            if "notes" not in cols:
                stmts.append("ALTER TABLE fiscal_documents ADD COLUMN notes VARCHAR(500)")
            if "extra_fields_json" not in cols:
                stmts.append("ALTER TABLE fiscal_documents ADD COLUMN extra_fields_json JSON")
            if "dispensed_at" not in cols:
                stmts.append("ALTER TABLE fiscal_documents ADD COLUMN dispensed_at VARCHAR(80)")
            if stmts:
                with engine.begin() as conn:
                    for stmt in stmts:
                        conn.execute(text(stmt))
        if inspector.has_table("users"):
            user_cols = {c["name"] for c in inspector.get_columns("users")}
            if "must_change_pin" not in user_cols:
                with engine.begin() as conn:
                    conn.execute(text("ALTER TABLE users ADD COLUMN must_change_pin BOOLEAN NOT NULL DEFAULT FALSE"))
    except Exception:
        # Leave startup non-fatal for read-only/special engines; create_all handles new DBs.
        pass
