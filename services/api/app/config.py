"""Environment-backed runtime configuration for the CausalChain API."""

from pydantic import Field, SecretStr, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from app import __version__


class Settings(BaseSettings):
    """Typed service configuration loaded from CAUSALCHAIN_* env vars."""

    model_config = SettingsConfigDict(
        env_prefix="CAUSALCHAIN_",
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        # Prevent Pydantic ValidationError strings/repr from echoing raw credentials.
        hide_input_in_errors=True,
    )

    app_name: str = "causalchain-api"
    app_version: str = __version__
    environment: str = "development"
    log_level: str = "INFO"

    # SecretStr prevents accidental leakage in repr() or validation errors.
    # Empty defaults avoid hard-coded credentials and allow startup without DBs.
    postgres_dsn: SecretStr = SecretStr("")
    postgres_host: str = ""
    postgres_port: int = Field(default=5432, ge=1, le=65535)
    postgres_db: str = ""
    postgres_user: str = ""
    postgres_password: SecretStr = SecretStr("")
    redis_url: SecretStr = SecretStr("")

    dependency_timeout_seconds: float = Field(default=2.0, gt=0.0, le=30.0)
    db_pool_min_size: int = Field(default=0, ge=0, le=20)
    db_pool_max_size: int = Field(default=5, ge=1, le=50)
    stream_name: str = "causalchain:shipments:v1"
    consumer_group: str = "tracking-projector-v1"
    worker_health_url: str = ""
    publisher_health_url: str = ""

    @model_validator(mode="after")
    def _validate_pool_bounds(self) -> "Settings":
        if self.db_pool_min_size > self.db_pool_max_size:
            raise ValueError("db_pool_min_size must not exceed db_pool_max_size")
        return self

    @property
    def has_postgres_config(self) -> bool:
        return bool(
            self.postgres_dsn.get_secret_value()
            or (self.postgres_host and self.postgres_db and self.postgres_user)
        )

    @property
    def has_redis_config(self) -> bool:
        return bool(self.redis_url.get_secret_value())
