# Debian (glibc) y no Alpine: el OCR de «Revisar fotos» usa onnxruntime-node, que no corre en musl
FROM node:20-slim
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm install --omit=dev

COPY . .

EXPOSE 6001
CMD ["node", "server.js"]
