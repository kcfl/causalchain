"""Environment-backed runtime configuration for the CausalChain API."""

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

from app import __version__


class Settings(BaseSettings):
    """Typed service configuration loaded from CAUSALCHAIN_* env vars."""

    model_config = SettingsConfigDict(
        env_prefix="CAUSALCHAIN_",
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    app_name: str = "causalchain-api"
    app_version: str = __version__
    environment: str = "development"
    log_level: str = "INFO"

    # Empty defaults avoid hard-coded credentials and allow startup without DBs.
    postgres_dsn: str = ""
    redis_url: str = ""

    dependency_timeout_seconds: float = Field(default=2.0, gt=0.0, le=30.0)
    db_pool_min_size: int = Field(default=0, ge=0, le=20)
    db_pool_max_size: int = Field(default=5, ge=1, le=50)
