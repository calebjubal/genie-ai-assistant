# The voice agent for LiveKit Cloud, which builds and runs this image (bonus: voice).
# LIVEKIT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET are given to it there. No other key is needed.
FROM node:24-slim
# Without these, no secure connection can be checked.
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY src ./src
# Nothing here needs to be an administrator.
USER node
ENV NODE_ENV=production
CMD ["node", "src/main.ts", "start"]
