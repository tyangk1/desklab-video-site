FROM node:22-alpine
WORKDIR /app
COPY package.json ./
COPY server ./server
COPY site ./site
RUN mkdir -p /app/data /app/media && chown node:node /app/data /app/media
USER node
ENV PORT=3000 DATA_DIR=/app/data MEDIA_DIR=/app/media
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:3000/healthz || exit 1
CMD ["node", "--disable-warning=ExperimentalWarning", "server/server.mjs"]
