FROM node:22-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY agent ./agent
COPY mcp-server ./mcp-server
COPY specs ./specs
COPY deployments.json ./
ENV PORT=10000
EXPOSE 10000
USER node
CMD ["node", "mcp-server/src/server.mjs"]
