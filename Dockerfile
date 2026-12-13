# distRA city node: federation server (7474) + GUI (8484, loopback by default).
# Pure Python standard library; no third-party packages are installed.
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PYTHONUTF8=1 \
    DISTRA_ROOT=/data/world \
    DISTRA_DISABLE_SARAY_SHELL=1

RUN groupadd --system --gid 10001 distra \
 && useradd --system --uid 10001 --gid distra --home-dir /data --shell /usr/sbin/nologin distra \
 && mkdir -p /data/world && chown -R distra:distra /data

WORKDIR /app
COPY pyproject.toml README.md LICENSE ./
COPY distra ./distra

USER 10001:10001
VOLUME ["/data"]
EXPOSE 7474 8484

HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:7474/healthz', timeout=2).status == 200 else 1)"

CMD ["python", "-m", "distra.cluster_bootstrap"]
