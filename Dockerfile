FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server.mjs coach.mjs checklist.html ./
ENV HOST=0.0.0.0 PORT=8000 CHECKLIST_HTML=/app/checklist.html
EXPOSE 8000
CMD ["node", "server.mjs"]
