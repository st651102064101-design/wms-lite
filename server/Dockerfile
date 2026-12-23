FROM node:24-alpine
WORKDIR /app
COPY server/server.js index.html ./
ENV PORT=8790 WMS_DATA=/data NODE_NO_WARNINGS=1 TZ=Asia/Bangkok
VOLUME /data
EXPOSE 8790
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:8790/api/health || exit 1
CMD ["node", "server.js"]
