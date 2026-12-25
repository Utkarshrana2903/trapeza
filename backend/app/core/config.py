from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    app_name: str = "Trapeza"
    environment: str = "development"
    default_currency: str = "INR"

    database_url: str
    database_admin_url: str
    redis_url: str

    jwt_secret_key: str
    jwt_algorithm: str = "HS256"
    access_token_expire_minutes: int = 30
    refresh_token_expire_days: int = 7

    api_key_hash_pepper: str
    webhook_signing_tolerance_seconds: int = 300
    webhook_poll_interval_seconds: float = 1.0
    webhook_retry_base_seconds: float = 1.5
    reconciliation_interval_seconds: float = 60.0

    otel_enabled: bool = True
    otel_exporter_otlp_endpoint: str = "http://jaeger:4318/v1/traces"
    log_json: bool = True


settings = Settings()
