FROM node:22-alpine
WORKDIR /opt/lab
RUN npm init -y && npm install --ignore-scripts --no-audit --no-fund --save-exact vitest@4.0.18 @date-fns/tz@1 @date-fns/utc@2 mocha@10 fast-check@3 sanctuary@3 sanctuary-identity@2 sinon@7 ava@6.4.1 parse-ms@4.0.0
ENV NODE_ENV=test
USER node
WORKDIR /work
ENTRYPOINT ["/bin/sh","/opt/lab/check.sh"]
COPY check.sh /opt/lab/check.sh
