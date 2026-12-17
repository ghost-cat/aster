# syntax=docker/dockerfile:1
FROM node:24-bookworm-slim AS build
WORKDIR /build
COPY package*.json ./
RUN npm ci --no-audit --no-fund
COPY build.mjs ./
COPY src ./src
COPY dist/assets ./dist/assets
COPY test ./test
RUN npm run build && npm test && test -s dist/index.html

FROM scratch AS assets
COPY --from=build /build/dist/index.html /index.html
