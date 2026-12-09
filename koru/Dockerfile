# Koru as Kutup's edge proxy (docker-compose.koru.yml; docs/self-hosting.md,
# "Koru edge (optional)"). Koru's sources are not in this repository: the
# `koru` build context is one commit of them (scripts/build-koru-image.sh).
# The proxy is built as Koru's own Dockerfile builds its `full` target, with
# the admin interface and its web pages, which only run when KORU_ADMIN
# turns them on (render.sh); beside it the image carries a static busybox,
# for the start script that writes koru.toml from Kutup's settings and for
# the health check, which the distroless base has no tool for.

ARG RUST_IMAGE=rust:1.99-slim-trixie
ARG NODE_IMAGE=node:22-trixie-slim
ARG BUSYBOX_IMAGE=busybox:1.37.0-musl
ARG RUNTIME_IMAGE=gcr.io/distroless/cc-debian13:nonroot

# The admin interface's web pages, as Koru's own Dockerfile builds them.
FROM ${NODE_IMAGE} AS ui
WORKDIR /src/ui
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
COPY --from=koru ui/package.json ui/pnpm-lock.yaml ./
RUN corepack enable && pnpm install --frozen-lockfile
COPY --from=koru ui/ ./
RUN pnpm test && pnpm build

FROM ${RUST_IMAGE} AS build
# zlib-ng (through Pingora) builds with cmake and a C++ compiler.
RUN apt-get update && apt-get install -y --no-install-recommends cmake g++ make && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY --from=koru Cargo.toml Cargo.lock clippy.toml ./
COPY --from=koru crates crates
COPY --from=ui /src/ui/dist ui/dist
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/usr/local/cargo/git \
    --mount=type=cache,target=/src/target,id=kutup-koru-target-full \
    cargo build --release --locked -p koru-cli && cp target/release/koru /koru
# State (the ACME account and certificates; the admin database and its
# client-certificate authority) and the written configuration,
# owned by the runtime user (65532 in distroless).
RUN mkdir -p /out/var/lib/koru/acme /out/var/lib/koru-admin /out/etc/koru \
    && chown -R 65532:65532 /out/var/lib/koru /out/var/lib/koru-admin /out/etc/koru

FROM ${BUSYBOX_IMAGE} AS busybox
# Its tools as links, for the start script (tr, sed) and the health check (wget).
RUN mkdir /tools && /bin/busybox --install -s /tools

FROM ${RUNTIME_IMAGE}
COPY --from=busybox /bin/busybox /bin/busybox
COPY --from=busybox /tools /usr/local/busybox
ENV PATH=/usr/local/bin:/usr/local/busybox
COPY --from=build /koru /usr/local/bin/koru
# --chown: a directory COPY makes is root's otherwise, and a new volume
# takes its owner from here (the admin interface writes its database in
# /var/lib/koru-admin).
COPY --from=build --chown=65532:65532 /out/var/lib/koru /var/lib/koru
COPY --from=build --chown=65532:65532 /out/var/lib/koru-admin /var/lib/koru-admin
COPY --from=build --chown=65532:65532 /out/etc/koru /etc/koru
COPY render.sh /usr/local/lib/kutup-koru/render.sh
USER 65532:65532
EXPOSE 8080 8443 9443
ENTRYPOINT ["/bin/busybox", "sh", "/usr/local/lib/kutup-koru/render.sh"]
CMD ["run"]
