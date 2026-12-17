# syntax=docker/dockerfile:1
FROM golang:1.25-bookworm AS build
WORKDIR /build
ENV CGO_ENABLED=0
COPY go.mod go.sum ./
RUN go mod download && go mod verify
COPY *.go schema.sql ./
RUN mkdir -p /out && go test -short ./... && go vet ./... && go test -c -o /out/aster.test . \
    && go build -trimpath -buildvcs=false -o /out/aster .

# Compose supplies the frontend artifact image as a named build context.
FROM busybox:1.37 AS integration
COPY --from=frontend_assets /index.html /app/frontend/dist/index.html
WORKDIR /app/backend
COPY --from=build /out/aster.test /usr/local/bin/aster.test
USER 10001:10001
ENTRYPOINT ["/usr/local/bin/aster.test","-test.v"]

FROM busybox:1.37 AS studio
WORKDIR /app
ENV ASTER_LISTEN=0.0.0.0:4321
RUN mkdir -p /var/lib/aster/sources && touch /var/lib/aster/sources/.keep \
    && chown -R 10001:10001 /var/lib/aster/sources && chmod 700 /var/lib/aster/sources
COPY --from=frontend_assets /index.html ./frontend/dist/index.html
COPY --from=build /out/aster /usr/local/bin/aster
USER 10001:10001
EXPOSE 4321
ENTRYPOINT ["/usr/local/bin/aster"]
