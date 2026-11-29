FROM node:22-bookworm-slim
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/playwright
WORKDIR /app
COPY packages/preview-sdk/package*.json packages/preview-sdk/
RUN npm --prefix packages/preview-sdk ci --omit=dev --no-audit --no-fund \
    && packages/preview-sdk/node_modules/.bin/playwright install --with-deps --only-shell chromium \
    && rm -rf /var/lib/apt/lists/* /root/.npm
COPY packages/preview-sdk/src/ packages/preview-sdk/src/
COPY packages/preview-sdk/LICENSE packages/preview-sdk/
COPY local_runner/browser_operation.mjs local_runner/preview_server.mjs local_runner/
RUN mkdir /profiles && chown node:node /profiles
USER node
CMD ["node", "local_runner/preview_server.mjs"]
