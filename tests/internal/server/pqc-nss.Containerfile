FROM docker.io/library/ubuntu:24.04
RUN apt-get update && apt-get install -y --no-install-recommends libnss3-tools
ENTRYPOINT ["certutil"]
