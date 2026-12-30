FROM postgres:17-alpine AS roots
# Copy only the PostgreSQL client and the shared libraries it links against.
RUN set -eu; mkdir -p /runtime/etc /runtime/tmp; chmod 1777 /runtime/tmp; \
    echo 'nodeira:x:65532:65532::/tmp:/sbin/nologin' > /runtime/etc/passwd; \
    for f in /usr/local/bin/pg_dump $(ldd /usr/local/bin/pg_dump | awk '{for(i=1;i<=NF;i++) if ($i ~ /^\//) print $i}'); do \
      mkdir -p "/runtime$(dirname "$f")"; cp -L "$f" "/runtime$f"; \
    done
FROM scratch
COPY --from=roots /runtime/ /
COPY --from=roots /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --chown=65532:65532 ops/volume/ /state/
COPY --chmod=0555 dist/nodeira-sync /nodeira-sync
USER 65532:65532
HEALTHCHECK --interval=15s --timeout=5s --start-period=15s --retries=3 CMD ["/nodeira-sync", "healthcheck"]
ENTRYPOINT ["/nodeira-sync"]
