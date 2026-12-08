# Fallback sandbox for C/C++, Make, Scala and anything without its own image.
# Build: docker build -t delulu/coding-sandbox:latest -f coding_agent/deploy/sandbox-polyglot.Dockerfile .
FROM ubuntu:24.04
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
      build-essential cmake ninja-build pkg-config git curl ca-certificates unzip zip \
      python3 python3-pip python3-venv nodejs npm golang-go openjdk-21-jdk-headless maven gradle \
      ruby-full php-cli composer rustc cargo \
    && rm -rf /var/lib/apt/lists/* \
    && ln -sf /usr/bin/python3 /usr/local/bin/python
RUN curl -fsSL "https://github.com/sbt/sbt/releases/download/v1.10.7/sbt-1.10.7.tgz" | tar xz -C /opt \
    && ln -s /opt/sbt/bin/sbt /usr/local/bin/sbt
WORKDIR /work
