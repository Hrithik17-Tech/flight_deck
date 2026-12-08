# The coding agent's server and workers. Workers start sandboxes through the host's Docker socket.
FROM python:3.12-slim
RUN apt-get update && apt-get install -y --no-install-recommends git ripgrep docker.io ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
RUN pip install --no-cache-dir "fastapi>=0.110" "uvicorn>=0.29" "httpx>=0.27" "openai>=2.0" "sqlalchemy>=2.0" \
    "psycopg[binary]>=3.2"
COPY coding_agent /app/coding_agent
ENV CODING_SANDBOX=docker CODING_WORK_DIR=/work PYTHONUNBUFFERED=1
# /work must be the same path on the host (sandboxes mount it through the host's Docker daemon)
VOLUME /work
EXPOSE 8090
CMD ["python", "-m", "coding_agent", "serve", "--port", "8090"]
