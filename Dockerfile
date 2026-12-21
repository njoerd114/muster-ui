FROM node:26-alpine

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8080

LABEL org.opencontainers.image.title="muster console" \
      org.opencontainers.image.description="A small web UI for managing a muster instance" \
      org.opencontainers.image.licenses="Apache-2.0"

WORKDIR /app

COPY package.json server.js LICENSE NOTICE ./
COPY public ./public

USER node
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.js"]
