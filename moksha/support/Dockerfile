FROM python:3.13-slim@sha256:168d3a5d10f2152f8e8d77b6843ac82c22a846cfefeef7afdf9aa630404e82a7
WORKDIR /app
RUN pip install --no-cache-dir aiohttp==3.14.5 base58==2.1.1 PyNaCl==1.6.2 && mkdir /data && chown 10001:10001 /data
COPY server.py inbox.py bridge.py ./
USER 10001:10001
CMD ["python", "-B", "server.py"]
