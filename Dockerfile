FROM node:24-bookworm-slim AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci
COPY index.html app.js styles.css vite.config.js ./
COPY src/ ./src/
RUN npm run build

FROM node:24-bookworm-slim
WORKDIR /app

ENV NODE_ENV=production \
    SF_HOST=0.0.0.0 \
    SF_PORT=4173 \
    SF_DATA_DIR=/data

RUN install -d -o node -g node -m 0700 /data
COPY --from=build /app/dist ./dist
COPY package.json server.js accounts.js ./

USER node
EXPOSE 4173
CMD ["node", "server.js"]
