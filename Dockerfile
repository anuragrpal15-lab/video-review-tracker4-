FROM node:22-alpine
WORKDIR /app
COPY . .
ENV PORT=3456
ENV HOST=0.0.0.0
EXPOSE 3456
CMD ["node", "server.js"]
