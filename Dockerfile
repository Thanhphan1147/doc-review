FROM node:22-alpine AS build
WORKDIR /app
ARG COMMIT_SHA=dev
ENV VITE_COMMIT_SHA=$COMMIT_SHA

COPY package.json package-lock.json ./
RUN npm ci

COPY index.html vite.config.js ./
COPY src ./src
COPY public ./public
RUN npm run build

FROM node:22-alpine

ENV NODE_ENV=production
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY server ./server
COPY --from=build /app/dist ./dist

ENV PORT=3080 DOCS_DIR=/docs DATA_DIR=/data
EXPOSE 3080

CMD ["node", "server/index.js"]
