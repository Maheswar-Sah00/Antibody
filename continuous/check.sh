set -eu
tar -xf /trial/tree.tar
if [ -f /trial/extra ]; then echo >> "$2"; cat /trial/extra >> "$2"; fi
ln -s /opt/lab/node_modules node_modules
if [ -f /trial/change ]; then cp /trial/change "$1"; fi
case "$3" in
  dates) echo 'export default {test:{include:["src/*/test.ts"]},cacheDir:"/tmp/vite"}' > vitest.config.mjs; echo '{"type":"module"}' > package.json; exec ./node_modules/.bin/vitest run --configLoader native --no-file-parallelism --reporter=tap-flat --testTimeout=10000 "$2";;
  ramda) echo '{"type":"module"}' > source/package.json; exec ./node_modules/.bin/mocha --reporter tap --timeout 10000 "$2";;
  esm) echo '{"type":"module"}' > package.json; exec node --test --test-reporter=tap "$2";;
  ava) echo '{"type":"module"}' > package.json; exec ./node_modules/.bin/ava --tap --no-worker-threads --no-cache --serial "$2";;
  *) exit 2;;
esac
