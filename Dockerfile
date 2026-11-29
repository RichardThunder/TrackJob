FROM node:22-bookworm-slim AS frontend
WORKDIR /ui
COPY frontend/package*.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

FROM scratch AS source
COPY backend/ /backend/
COPY migrations/ /migrations/
COPY alembic.ini /

FROM python:3.13-slim-bookworm AS base
WORKDIR /app
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
COPY backend/requirements.txt backend/requirements.txt
RUN pip install --no-cache-dir -r backend/requirements.txt

FROM base AS workflow
RUN apt-get update && apt-get install -y --no-install-recommends tesseract-ocr tesseract-ocr-chi-sim tesseract-ocr-eng && rm -rf /var/lib/apt/lists/*
COPY local_runner/requirements.txt local_runner/requirements.txt
RUN --mount=from=ghcr.io/astral-sh/uv:0.9.9,source=/uv,target=/usr/local/bin/uv \
    --mount=type=cache,target=/root/.cache/uv \
    uv pip install --system --link-mode=copy -r local_runner/requirements.txt
COPY --from=source / /app/
COPY local_runner/ local_runner/
COPY docker/local/runtime.py docker/local/runtime.py
COPY tests/fixtures/recruitment_form.html tests/fixtures/recruitment_form.html
COPY --from=frontend /ui/dist frontend/dist
ENTRYPOINT ["python","/app/docker/local/runtime.py"]

FROM base AS server
COPY --from=source / /app/
COPY --from=frontend /ui/dist frontend/dist
CMD ["uvicorn","backend.app:app","--host","0.0.0.0","--port","8000"]
