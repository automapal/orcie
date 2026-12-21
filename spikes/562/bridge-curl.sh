H='-H x-api-key:sk-bridge-local -H anthropic-version:2023-06-01 -H content-type:application/json'
T='"tools":[{"name":"get_x","description":"d","input_schema":{"type":"object","properties":{"cmd":{"type":"string"}}}}]'
M='{"role":"user","content":"hi"},{"role":"assistant","content":[{"type":"tool_use","id":"call_1","name":"get_x","input":{"cmd":"echo hi"}}]},{"role":"user","content":[{"type":"tool_result","tool_use_id":"call_1","content":"hi-result"}]}'
echo "--1 nonstream"; curl -s localhost:4111/v1/messages $H -d "{\"model\":\"bridge-model\",\"max_tokens\":64,$T,\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}"; echo
echo "--2 tool_result"; curl -s localhost:4111/v1/messages $H -d "{\"model\":\"bridge-model\",\"max_tokens\":64,$T,\"messages\":[$M]}"; echo
echo "--3 stream"; curl -sN localhost:4111/v1/messages $H -d "{\"model\":\"bridge-model\",\"max_tokens\":64,\"stream\":true,$T,\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}" | cut -c1-220
echo "--4 stream final"; curl -sN localhost:4111/v1/messages $H -d "{\"model\":\"bridge-model\",\"max_tokens\":64,\"stream\":true,$T,\"messages\":[$M]}" | cut -c1-220
