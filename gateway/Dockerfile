ARG BASE_IMAGE=python:3.12-slim-bookworm
FROM ${BASE_IMAGE}
USER root
ENTRYPOINT []
WORKDIR /app
COPY gateway/requirements.txt /app/gateway/requirements.txt
RUN pip install --no-cache-dir -r /app/gateway/requirements.txt \
    && (id amphionlive >/dev/null 2>&1 || useradd --uid 10001 --create-home amphionlive) \
    && mkdir -p /var/lib/amphionlive \
    && chown 10001:10001 /var/lib/amphionlive
COPY gateway /app/gateway
COPY model_serving/amphionlive1/session_transport.py /app/model_serving/amphionlive1/session_transport.py
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    DUPLEX_ROOT=/var/lib/amphionlive \
    DUPLEX_LEGACY_TOKEN_ENABLED=0
USER 10001:10001
EXPOSE 8765
CMD ["python", "-B", "gateway/auth_gateway.py"]
