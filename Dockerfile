FROM node:26-alpine AS runtime

# به‌روزرسانی بسته‌های سیستم‌عامل ایمیج (پایگاه‌داده WASM است و کامپایل بومی لازم ندارد)
RUN echo "os-refresh 2026-12-09" && apk upgrade --no-cache

WORKDIR /app
ENV NODE_ENV=production \
    PORT=3000 \
    DATA_DIR=/data

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund || npm install --omit=dev --no-audit --no-fund

COPY server ./server
COPY public ./public

RUN mkdir -p /data && chown -R node:node /data /app
USER node

EXPOSE 3000
CMD ["node", "server/index.js"]
