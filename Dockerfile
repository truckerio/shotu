FROM node:22-bookworm-slim AS pdf-runtime

ENV NODE_ENV=production
ENV CHROME_PATH=/usr/bin/chromium

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    ca-certificates \
    chromium \
    tini \
    fonts-liberation \
  && rm -rf /var/lib/apt/lists/*

FROM pdf-runtime AS app
WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY . .
RUN npm run build

# Reap orphaned browser helpers even when the host supplies PID 1.
CMD ["/usr/bin/tini", "-s", "--", "npm", "start"]
