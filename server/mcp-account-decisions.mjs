// Explicit same-origin account profile. Agent credentials continue through the
// hosted MCP transport. Authorization and mutation are shared with Room HTTP.
import { accessDecisionGate } from "./decision-gate-access.mjs";
import { hostedRoomTools } from "./mcp-hosted-tools.mjs";
import { diagnoseArguments, mcpCallError, mcpInvalidRequest } from "./mcp-arg-errors.mjs";
import { handleMcpJoinRpc } from "./mcp-http.mjs";

const names = new Set(["room_list_needs_you", "room_read_decision_gate", "room_record_decision"]);

export function accountDecisionRpc(message, {store, token, sessionBinding, protectMutation}) {
  const { id, method, params } = message ?? {};
  if (message?.jsonrpc !== "2.0" || typeof method !== "string") return mcpInvalidRequest();
  if (id === undefined) return null;
  if (!(typeof id === "string" && id.length <= 128 || Number.isSafeInteger(id))) return mcpInvalidRequest();
  if (method === "initialize" || method === "ping") {
    const reply = handleMcpJoinRpc(message);
    if (method === "initialize" && reply.result) reply.result.instructions = "Use the current signed-in account to read or resolve eligible Room Ask decisions.";
    return reply;
  }
  const tools = hostedRoomTools.filter(tool => names.has(tool.name));
  if (method === "tools/list") return {jsonrpc:"2.0", id, result:{tools}};
  if (method !== "tools/call") return {jsonrpc:"2.0", id, error:{code:-32601, message:"Method not found"}};
  const tool = tools.find(tool => tool.name === params?.name);
  if (!tool) return mcpCallError(id, {reason:"unknown_tool", tool:params?.name});
  const args = params.arguments;
  const problems = diagnoseArguments(tool.inputSchema, args);
  if (problems) return mcpCallError(id, {reason:"invalid_arguments",tool:tool.name,...problems});
  try {
    const record = tool.name === "room_record_decision" ? args : undefined;
    if (record) protectMutation();
    const value = accessDecisionGate(store,token,args.roomId,{askId:args.askId,focus:args.focus,record,sessionBinding,humanSession:true});
    return {jsonrpc:"2.0", id, result:{content:[{type:"text",text:JSON.stringify(value)}],structuredContent:value}};
  } catch (err) {
    if (!Number.isInteger(err.status) || err.status < 400 || err.status >= 500 || typeof err.code !== "string") throw err;
    const error = {status:err.status,code:err.code,message:err.message};
    return {jsonrpc:"2.0", id, result:{isError:true,content:[{type:"text",text:err.message}],structuredContent:{error}}};
  }
}
