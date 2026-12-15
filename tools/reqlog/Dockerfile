# reqlog (main.go): a pass-through proxy that logs every request with its
# body, for docker-compose.reqlog.yml. Standard library only.
FROM golang:1.25-alpine AS build
WORKDIR /src
COPY main.go go.mod ./
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /reqlog .

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /reqlog /reqlog
USER 65532:65532
ENTRYPOINT ["/reqlog"]
