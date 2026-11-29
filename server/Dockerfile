FROM node:24-alpine
WORKDIR /app
COPY server/src ./server/src
COPY src/shared ./src/shared
ENV NODE_ENV=production PORT=8787 DB_PATH=/data/vietsub.db
VOLUME /data
EXPOSE 8787
CMD ["node", "server/src/index.ts"]
