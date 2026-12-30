FROM postgres:17-alpine AS roots
FROM scratch
COPY --from=roots /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --chown=65532:65532 ops/volume/ /state/
COPY --chmod=0555 dist/nodeira-sync /nodeira-sync
USER 65532:65532
HEALTHCHECK --interval=15s --timeout=5s --start-period=15s --retries=3 CMD ["/nodeira-sync", "healthcheck"]
ENTRYPOINT ["/nodeira-sync"]
