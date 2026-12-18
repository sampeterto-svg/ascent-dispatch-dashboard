FROM node:20-alpine

WORKDIR /app

COPY package*.json ./
RUN npm install --omit=dev 2>/dev/null || true

COPY server.js ./
COPY public ./public

ENV NODE_ENV=production
ENV DATA_DIR=/data
ENV PORT=3000

EXPOSE 3000

CMD ["node", "server.js"]
