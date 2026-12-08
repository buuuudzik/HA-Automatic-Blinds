FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY scene-movement.mjs ./
COPY core ./core
COPY cards ./cards
COPY web/translations.js web/blind-visual.js web/zone-preset.js ./web/
COPY web/solar-grid.js web/sun-paths.js web/scene-schedule.js ./web/
RUN npm run build

FROM node:24-alpine
WORKDIR /app
COPY config.yaml ./
COPY *.mjs ./
COPY web ./web
COPY --from=build /app/core.mjs ./
COPY --from=build /app/web/automatic-blinds-cards.js ./web/
COPY --from=build /app/node_modules/yaml ./node_modules/yaml
COPY custom_components ./custom_components
CMD ["node", "server.mjs"]
