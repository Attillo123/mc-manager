FROM golang:1.25-alpine AS build
WORKDIR /src
COPY go.mod ./
COPY cmd ./cmd
COPY internal ./internal
RUN CGO_ENABLED=0 go build -trimpath -o /out/mc-runtime ./cmd/mc-runtime \
 && CGO_ENABLED=0 go build -trimpath -o /out/mcctl ./cmd/mcctl

FROM eclipse-temurin:8-jre-alpine AS java8
FROM eclipse-temurin:17-jre-alpine AS java17
FROM eclipse-temurin:25-jre-alpine AS java25
FROM eclipse-temurin:21-jre-alpine AS native
COPY --from=java8 /opt/java/openjdk /opt/java/8
COPY --from=java17 /opt/java/openjdk /opt/java/17
COPY --from=java25 /opt/java/openjdk /opt/java/25
ENV MC_RUNTIME_EXTRA_JAVA=/opt/java/8/bin/java:/opt/java/17/bin/java:/opt/java/25/bin/java
RUN for j in 8 17 25 openjdk; do /opt/java/$j/bin/java -version || exit 1; done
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
