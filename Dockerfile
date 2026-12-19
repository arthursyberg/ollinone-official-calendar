# Calendar's one image ("web" in apps/calendar/ollinone.yaml).
# The Hub runs it as this USER with a read-only root, /tmp as the only
# writable place, all capabilities dropped and 10 s to stop after SIGTERM.
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json vite.config.ts ./
COPY src ./src
COPY web ./web
RUN npm run build && npm prune --omit=dev

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production PORT=8080
# Test images only (seam 2, test/seam2): treat Hub access tokens as running
# out after this many seconds. Empty, as in every release image, means off.
ARG CALENDAR_TEST_ACCESS_TOKEN_SECONDS=""
ENV CALENDAR_TEST_ACCESS_TOKEN_SECONDS=${CALENDAR_TEST_ACCESS_TOKEN_SECONDS}
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/web/dist ./web/dist
COPY drizzle ./drizzle
USER 65534:65534
EXPOSE 8080
# node itself is PID 1 (not npm), so it gets SIGTERM and handles it.
CMD ["node", "dist/main.js"]
