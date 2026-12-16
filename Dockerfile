# syntax=docker/dockerfile:1

# ---- Build ---------------------------------------------------------------------
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY web/package.json web/
RUN npm ci
COPY . .
RUN npm run build

# ---- Runtime -------------------------------------------------------------------
FROM node:24-alpine
ENV NODE_ENV=production \
    NODE_OPTIONS=--disable-warning=ExperimentalWarning \
    DATA_DIR=/data \
    PORT=3000
WORKDIR /app
# libraw-tools: dcraw_emu develops RAW files (demosaic, camera colour matrix) into linear 16-bit RGB.
# exiftool: copies the metadata of the original into the finished JPEG and reads the shooting data (photo info).
RUN apk add --no-cache libraw-tools exiftool
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY web/package.json web/
RUN npm ci --omit=dev --workspace server --include-workspace-root=false && npm cache clean --force
COPY --from=build /app/server/dist server/dist
COPY server/lensfun server/lensfun
COPY --from=build /app/web/dist web/dist
RUN mkdir -p /data
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server/dist/index.js"]
