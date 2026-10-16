FROM node:22-bookworm-slim
WORKDIR /welcome
COPY welcome/server.mjs welcome/index.html welcome/unavailable.html ./
ENV NODE_ENV=production PORT=8080
USER 1000:1000
EXPOSE 8080
CMD ["node", "server.mjs"]
