FROM node:22-alpine

ENV NODE_ENV=production
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY server ./server
COPY public ./public

ENV PORT=3080 DOCS_DIR=/docs DATA_DIR=/data
EXPOSE 3080

CMD ["node", "server/index.js"]
