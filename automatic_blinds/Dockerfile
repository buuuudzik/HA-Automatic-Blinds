FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY core ./core
COPY web/solar-grid.js ./web/solar-grid.js
RUN npm run build

FROM node:24-alpine
WORKDIR /app
COPY configuration.mjs home-assistant.mjs runtime.mjs server.mjs ./
COPY web ./web
COPY --from=build /app/core.mjs ./
CMD ["node", "server.mjs"]
