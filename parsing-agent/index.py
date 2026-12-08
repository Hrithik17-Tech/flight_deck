"""Vercel entry point: the POA API and dashboard as one serverless function (POA_SERVERLESS=1).

State lives in Postgres (DATABASE_URL / POSTGRES_URL from the Vercel Neon integration, or POA_DB); the function's
disk is scratch space only. Runs advance one stage per POST /api/runs/{id}/step, which the dashboard calls while a
run page is open."""
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
os.environ.setdefault("POA_SERVERLESS", "1")

from poa.cli import build  # noqa: E402
from poa.server import create_app  # noqa: E402

app = create_app(build(), start_worker=False)
