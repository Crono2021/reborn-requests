# Alternativa con Docker (p. ej. Dokploy). Sin dependencias de ejecución.
FROM node:24-alpine
WORKDIR /app
COPY package.json ./
COPY src ./src
COPY public ./public
ENV DATA_DIR=/data BIND=0.0.0.0 PORT=8090 NODE_ENV=production
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 8090
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:8090/healthz || exit 1
CMD ["node", "src/server.ts"]
