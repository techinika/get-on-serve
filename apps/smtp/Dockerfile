FROM node:24-alpine
WORKDIR /srv
RUN npm install --global pnpm@12.14.0
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/smtp/package.json ./apps/smtp/
RUN pnpm --filter @serve/smtp install --prod --frozen-lockfile
COPY apps/smtp/relay.js apps/smtp/server.js ./apps/smtp/
USER node
EXPOSE 2587 2465
CMD ["node", "apps/smtp/server.js"]
