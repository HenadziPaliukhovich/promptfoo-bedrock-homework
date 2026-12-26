# The service has no npm dependencies, so there is nothing to install.
FROM node:24-alpine
WORKDIR /app
COPY package.json prompt-triage.txt ./
COPY src ./src
RUN mkdir /data && chown node:node /data
ENV NODE_ENV=production TRIAGE_HOST=0.0.0.0 TRIAGE_PORT=8080 TRIAGE_DATA_DIR=/data
# node:sqlite prints a warning on every start.
ENV NODE_OPTIONS=--disable-warning=ExperimentalWarning
USER node
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --start-interval=1s \
  CMD wget -q -O /dev/null http://127.0.0.1:8080/healthz || exit 1
CMD ["node", "src/main.mjs"]
