# Für Home Assistant, siehe config.yaml
FROM python:3.13-slim

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir --only-binary :all: -r requirements.txt
COPY laufcoach laufcoach

# 172.30.32.2 ist Home Assistant. Nur von dort sind Zugriffe erlaubt, die Anmeldung läuft dort.
ENV PYTHONUNBUFFERED=1 LAUFCOACH_DATA=/data LAUFCOACH_PORT=8099 LAUFCOACH_PROXY=172.30.32.2

ARG BUILD_VERSION BUILD_ARCH
LABEL io.hass.version="${BUILD_VERSION}" io.hass.type="app" io.hass.arch="${BUILD_ARCH}"

CMD ["python", "-m", "laufcoach"]
