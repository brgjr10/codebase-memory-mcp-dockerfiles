FROM alpine:latest

RUN apk add --no-cache curl ca-certificates nodejs

RUN mkdir -p /app /data/.cache/codebase-memory-mcp
COPY server.mjs /app/server.mjs

ENV CBM_CACHE_DIR=/data/.cache/codebase-memory-mcp
ENV CBM_LOG_LEVEL=info

EXPOSE 9749

VOLUME /data

ENTRYPOINT ["/bin/sh", "-c", "\
    arch=$(cat /etc/apk/arch) && \
    case \"$arch\" in \
      x86_64) platform=amd64 ;; \
      aarch64) platform=arm64 ;; \
      *) echo \"Unsupported: $arch\" && exit 1 ;; \
    esac && \
    curl -fsSL -o /tmp/cbm.tar.gz \"https://github.com/DeusData/codebase-memory-mcp/releases/latest/download/codebase-memory-mcp-ui-linux-$platform-portable.tar.gz\" && \
    tar -xzf /tmp/cbm.tar.gz -C /tmp && \
    cp /tmp/codebase-memory-mcp /usr/local/bin/codebase-memory-mcp && \
    chmod +x /usr/local/bin/codebase-memory-mcp && \
    rm -rf /tmp/cbm.tar.gz /tmp/codebase-memory-mcp* && \
    node /app/server.mjs \
"]
