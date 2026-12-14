FROM golang:1.25-alpine AS build
WORKDIR /src
COPY go.mod ./
COPY cmd ./cmd
COPY internal ./internal
RUN CGO_ENABLED=0 go build -trimpath -o /out/mc-runtime ./cmd/mc-runtime \
 && CGO_ENABLED=0 go build -trimpath -o /out/mcctl ./cmd/mcctl

FROM eclipse-temurin:21-jre-alpine AS native
RUN apk add --no-cache ca-certificates
COPY --from=build /out/ /usr/local/bin/
USER 65532:65532
EXPOSE 8090
ENTRYPOINT ["mc-runtime"]

FROM alpine:3.23 AS health
RUN apk add --no-cache ca-certificates
COPY --from=build /out/ /usr/local/bin/
USER 65532:65532
EXPOSE 8090
ENTRYPOINT ["mc-runtime"]
