# syntax=docker/dockerfile:1

ARG MAVEN_IMAGE=maven:3.9.16-eclipse-temurin-17@sha256:1a352420f7aba21f5ad08df31bab55f74c013fb491f1ae8ab1dd7ff9ed698584
ARG JRE_IMAGE=eclipse-temurin:17.0.21.1_2-jre-noble@sha256:f6a19c1962bad247c71c7a265ea3bd4798a09791fd09b5b43ef91cca6c70902e

FROM ${MAVEN_IMAGE} AS build

ARG LANGUAGETOOL_VERSION=6.8
ARG LANGUAGETOOL_COMMIT=e807fcde6a6506191e1470744d2345da28c26be6

WORKDIR /src
RUN git init languagetool \
    && cd languagetool \
    && git remote add origin https://github.com/languagetool-org/languagetool.git \
    && git fetch --depth=1 origin "${LANGUAGETOOL_COMMIT}" \
    && git checkout --detach FETCH_HEAD \
    && test "$(git rev-parse HEAD)" = "${LANGUAGETOOL_COMMIT}"

WORKDIR /src/languagetool
COPY maven-settings.xml /build-maven-settings.xml
ARG SECURITY_OVERRIDE_GRPC_VERSION=1.86.0
ARG SECURITY_OVERRIDE_LETTUCE_VERSION=7.9.0.RELEASE
ARG SECURITY_OVERRIDE_OPENNLP_VERSION=1.9.5
ARG SECURITY_OVERRIDE_GUAVA_VERSION=33.7.2-jre
ARG SECURITY_OVERRIDE_JACKSON_VERSION=2.18.11

RUN --mount=type=cache,target=/root/.m2/repository,sharing=locked \
    mvn --settings /build-maven-settings.xml --projects languagetool-standalone --also-make package -DskipTests -ntp \
        -Dio.grpc.version="${SECURITY_OVERRIDE_GRPC_VERSION}" \
        -Dio.lettuce.version="${SECURITY_OVERRIDE_LETTUCE_VERSION}" \
        -Dorg.apache.opennlp.opennlp-tools.version="${SECURITY_OVERRIDE_OPENNLP_VERSION}" \
        -Dguava.version="${SECURITY_OVERRIDE_GUAVA_VERSION}" \
        -Djackson.version="${SECURITY_OVERRIDE_JACKSON_VERSION}" \
    && mkdir -p /dist \
    && cd /dist \
    && jar xf /src/languagetool/languagetool-standalone/target/LanguageTool-*.zip \
    && mv LanguageTool-* LanguageTool

RUN cp /src/languagetool/COPYING.txt /dist/LanguageTool/COPYING.txt

FROM ${JRE_IMAGE} AS runtime

ARG LANGUAGETOOL_VERSION=6.8
ARG LANGUAGETOOL_COMMIT=e807fcde6a6506191e1470744d2345da28c26be6

LABEL org.opencontainers.image.title="warpgogol-language-tools-languagetool" \
      org.opencontainers.image.description="Product-owned LanguageTool backend image for Warpgogol Language Tools" \
      org.opencontainers.image.source="https://github.com/syrokomskyi/language-tools" \
      org.opencontainers.image.version="${LANGUAGETOOL_VERSION}" \
      org.opencontainers.image.revision="${LANGUAGETOOL_COMMIT}"

RUN groupadd --system languagetool \
    && useradd --system --gid languagetool --home-dir /LanguageTool --no-create-home languagetool \
    && apt-get purge -y --allow-remove-essential login passwd

COPY --from=build --chown=languagetool:languagetool /dist/LanguageTool /LanguageTool
COPY --chown=languagetool:languagetool --chmod=0755 start.sh /LanguageTool/start.sh
COPY --chown=languagetool:languagetool THIRD-PARTY-NOTICES.md /licenses/THIRD-PARTY-NOTICES.md

USER languagetool
WORKDIR /LanguageTool

EXPOSE 8010
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD curl --fail --silent --show-error http://127.0.0.1:8010/v2/info >/dev/null || exit 1

CMD ["/LanguageTool/start.sh"]
