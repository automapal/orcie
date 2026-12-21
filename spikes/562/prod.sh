#!/bin/bash
# usage: prod.sh <label> <wire_api|none> <stubflags...>  Runs the production codexArgs (args.json) with only the provider entry swapped.
# env PROVIDER_EXTRA appended inside provider table, KEYENV=1 to give env_key. FRONT=1 puts a key-injecting proxy in front of the stub.
label=$1; wire=$2; shift 2
d=/data/tmp/codex-spike/prod-$label; rm -rf $d; mkdir -p $d/home $d/ws
export STUB_LOG=$d/stub.log STUB_DUMP=$d/dump.jsonl
node openai-stub.mjs 0 "$@" > $d/stub.out 2>&1 & sp=$!
for i in $(seq 50); do grep -q listening $d/stub.out && break; sleep 0.1; done
port=$(grep -o '[0-9]*$' $d/stub.out); target=$port
if [ -n "$FRONT" ]; then
  node -e 'const http=require("http");const [,to,key]=process.argv;http.createServer((q,s)=>{const h={...q.headers,authorization:"Bearer "+key};const p=http.request({host:"127.0.0.1",port:to,path:q.url,method:q.method,headers:h},r=>{s.writeHead(r.statusCode,r.headers);r.pipe(s)});q.pipe(p)}).listen(0,"127.0.0.1",function(){console.log(this.address().port)})' $port sk-injected-999 > $d/front.out & fp=$!
  sleep 0.5; target=$(cat $d/front.out)
fi
node -e 'require("http").createServer((q,s)=>{require("fs").appendFileSync(process.argv[1],q.method+" "+q.url+"\n");s.end()}).on("connect",(q,c)=>{require("fs").appendFileSync(process.argv[1],"CONNECT "+q.url+"\n");c.end()}).listen(0,"127.0.0.1",function(){console.log(this.address().port)})' $d/trap.log > $d/trap.out & tp=$!
sleep 0.5; tport=$(cat $d/trap.out)
node -e '
const a=require("/data/tmp/codex-spike/args.json");const i=a.findIndex(x=>x.startsWith("model_providers.orcie="));
const [,t,w]=process.argv;const key=process.env.KEYENV?",env_key=\"ORCIE_MODEL_KEY\"":"";
a[i]=`model_providers.orcie={name="orcie",base_url="http://127.0.0.1:${t}/v1",wire_api="${w}"${key}${process.env.PROVIDER_EXTRA||""}}`;
require("fs").writeFileSync(process.argv[3],JSON.stringify(a))' $target $wire $d/args.json
cd $d/ws
mapfile -t A < <(node -e 'console.log(require(process.argv[1]).join("\n"))' $d/args.json)
echo "go" | env -i PATH=$PATH HOME=$d/home CODEX_HOME=$d/home ${NOKEYENV:-ORCIE_MODEL_KEY=${MODELKEY:-sk-secret-123}} HTTP_PROXY=http://127.0.0.1:$tport HTTPS_PROXY=http://127.0.0.1:$tport NO_PROXY=127.0.0.1,localhost \
 timeout 90 /data/tmp/codex-spike/node_modules/.bin/codex "${A[@]}" > $d/codex.out 2> $d/codex.err; echo "exit=$?" > $d/exit
kill $sp $tp $fp 2>/dev/null
echo "== $label wire=$wire $(cat $d/exit)"; echo "-- stub log"; cut -c1-300 $d/stub.log; echo "-- trap log"; cat $d/trap.log; echo "-- codex out"; tail -c 1200 $d/codex.out; echo "-- codex err"; tail -c 700 $d/codex.err
