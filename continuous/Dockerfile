FROM node:22-alpine
WORKDIR /opt/lab
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
ENV NODE_ENV=test
USER node
WORKDIR /work
ENTRYPOINT ["/bin/sh","/opt/lab/check.sh"]
COPY check.sh /opt/lab/check.sh
