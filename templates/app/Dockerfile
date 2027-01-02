FROM node:26-alpine
ENV NODE_ENV=production
WORKDIR /app

# Installed again only when these two files change.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY . .
# For uploaded files, if there is no bucket.
RUN mkdir .files && chown node:node .files
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT || 3000}/health/live`).then((res) => process.exit(res.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "src/server.js"]
