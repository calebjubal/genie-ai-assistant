"""Settings from the environment. Every one is explained in .env.example."""

from functools import lru_cache

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    # Empty values in .env count as "not set", so the example file can be copied as it is.
    model_config = SettingsConfigDict(env_file=".env", env_ignore_empty=True, extra="ignore")

    database_url: str | None = None
    database_url_unpooled: str | None = None
    web_origins: str = "http://localhost:3000"
    proxy_secret: str | None = None
    # Why the limits: a typo must not create confirmations that never expire.
    confirmation_ttl_minutes: float = Field(default=10, gt=0, le=60)
    sim_seconds_per_minute: float = Field(default=5, gt=0)
    eval_tokens_per_minute: int = Field(default=60, gt=0)
    # Suggestions ask Open-Meteo about the weather in the user's city. Off: time of day only.
    weather: bool = True
    # Restaurants take orders only within their open_hours. Off: is_open alone decides, at any hour.
    opening_hours: bool = True
    demo_password: str | None = None
    dataset_dir: str = "../data"
    # Set by Vercel itself.
    vercel: bool = False

    @field_validator("proxy_secret")
    @classmethod
    def long_enough(cls, value: str | None) -> str | None:
        if value is not None and len(value) < 32:
            raise ValueError("PROXY_SECRET must have at least 32 characters")
        return value

    @property
    def allowed_origins(self) -> set[str]:
        return {origin.strip().rstrip("/") for origin in self.web_origins.split(",") if origin.strip()}


@lru_cache
def get_settings() -> Settings:
    return Settings()
