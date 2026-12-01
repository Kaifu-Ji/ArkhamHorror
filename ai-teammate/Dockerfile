FROM node:24.7.0-alpine

WORKDIR /app

COPY ai-teammate/package.json ai-teammate/package-lock.json ./
RUN npm ci

COPY ai-teammate/tsconfig.json ./
COPY ai-teammate/src ./src
RUN npm run build

RUN mkdir -p /app/data

EXPOSE 3100

CMD ["node", "dist/index.js"]
