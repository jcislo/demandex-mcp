# Glama/CI build — starts the stdio MCP server; free tools need no env,
# paid tools need EVM_PRIVATE_KEY (USDC wallet on Base) at runtime.
FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
COPY src ./src
RUN npm ci
ENTRYPOINT ["node", "build/index.js"]
