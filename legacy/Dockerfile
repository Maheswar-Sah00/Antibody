FROM node:22-alpine
WORKDIR /opt/runner
RUN npm init -y && npm install --ignore-scripts --no-fund --no-audit --save-exact ava@6.4.1 parse-ms@4.0.0
ENV NODE_ENV=test
USER node
ENTRYPOINT ["/bin/sh","-ec","cp -R /trial/. /work/ && ln -s /opt/runner/node_modules /work/node_modules && cd /work && /opt/runner/node_modules/.bin/ava --tap --no-worker-threads --no-cache --serial test.js"]
