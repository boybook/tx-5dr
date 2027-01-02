FROM node:22.23.4-bookworm-slim@sha256:5ec23b7c622b00547753bc6ffd78085dd868a68aeb41c8e0a1418f033e13d96d
RUN apt-get update && apt-get install -y --no-install-recommends iptables util-linux ca-certificates curl libicu72 libssl3 libkrb5-3 && rm -rf /var/lib/apt/lists/*
COPY --chmod=755 ossutil /usr/local/bin/
WORKDIR /home/node/runner
ADD --chown=node:node runner.tar.gz ./
RUN chown node:node .
USER node
RUN ./bin/Runner.Listener --version && ossutil version
COPY release-http.mjs release-transfer.mjs /opt/publisher/
USER root
COPY --chmod=755 isolate.sh /usr/local/bin/
ENTRYPOINT ["isolate.sh"]
CMD ["./run.sh"]
