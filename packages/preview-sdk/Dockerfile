FROM node:22-bookworm-slim
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/playwright
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund \
 && ./node_modules/.bin/playwright install --with-deps --only-shell chromium \
 && rm -rf /var/lib/apt/lists/* /root/.npm
COPY bin/ ./bin/
COPY src/ ./src/
COPY types/ ./types/
COPY LICENSE README.md ./
RUN mkdir -p /data/profiles /data/uploads \
 && chown node:node /data/profiles /data/uploads \
 && chmod 700 /data/profiles
USER node
ENV HOST=0.0.0.0 PORT=8003 PREVIEW_PROFILE_ROOT=/data/profiles PREVIEW_UPLOAD_ROOT=/data/uploads
EXPOSE 8003
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 CMD node -e "const prefix = ('/' + (process.env.PREVIEW_BASE_PATH || '')).replace(/^\/+/, '/').replace(/\/+$/, ''); fetch('http://127.0.0.1:' + (process.env.PREVIEW_PORT || process.env.PORT || 8003) + prefix + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["node", "bin/preview-sdk-server.mjs"]
