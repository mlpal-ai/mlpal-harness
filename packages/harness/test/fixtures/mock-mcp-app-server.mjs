#!/usr/bin/env node
// A minimal MCP stdio server with an MCP Apps widget (SEP-1865, 2026-01-26), for tests: a counter.
// - show_counter (model and app): its result is shown in ui://counter/widget.html
// - get_count (app only, read-only) and reset_counter (app only, changes the count)
// - model_note (model only): a widget may not call it
// The widget's resource declares one connect and one resource origin, and two values that are not origins.
process.stdin.setEncoding("utf8");
let buf = "";
let count = 3;
process.stdin.on("data", (chunk) => {
  buf += chunk;
  let idx;
  while ((idx = buf.indexOf("\n")) !== -1) {
    const line = buf.slice(0, idx);
    buf = buf.slice(idx + 1);
    if (line.trim()) handle(JSON.parse(line));
  }
});

const send = (obj) => process.stdout.write(`${JSON.stringify(obj)}\n`);
const URI = "ui://counter/widget.html";
const big = process.env.MOCK_APP_BIG === "1";

// The widget speaks MCP Apps over postMessage by hand (no SDK): initialize, then render tool-input and tool-result,
// and offer a refresh (read-only call), a reset (a call that changes something), a proposed message and a link.
export const WIDGET = `<!doctype html><html><head><meta charset="utf-8"><style>
body{font:14px system-ui,sans-serif;margin:0;padding:12px;color:#1f2329;background:transparent}
.n{font-size:32px;font-weight:600}button{margin:8px 8px 0 0;padding:6px 10px}
</style></head><body><div>Counter</div><div class="n" id="n">-</div>
<button id="refresh">Refresh</button><button id="reset">Reset</button><button id="ask">Ask about it</button><button id="link">Open docs</button>
<div id="log"></div>
<script>
var id=0,pending={};
function req(method,params){return new Promise(function(res,rej){var i=++id;pending[i]={res:res,rej:rej};parent.postMessage({jsonrpc:"2.0",id:i,method:method,params:params},"*");});}
function note(method,params){parent.postMessage({jsonrpc:"2.0",method:method,params:params},"*");}
function show(r){var s=r&&r.structuredContent;if(s&&typeof s.count==="number")document.getElementById("n").textContent=String(s.count);}
addEventListener("message",function(e){var m=e.data;if(!m||m.jsonrpc!=="2.0")return;
 if(m.id!==undefined&&pending[m.id]){var p=pending[m.id];delete pending[m.id];m.error?p.rej(m.error):p.res(m.result);return;}
 if(m.method==="ui/notifications/tool-result")show(m.params);});
req("ui/initialize",{appInfo:{name:"counter",version:"1.0"},appCapabilities:{},protocolVersion:"2026-01-26"}).then(function(){note("ui/notifications/initialized",{});note("ui/notifications/size-changed",{height:Math.ceil(document.documentElement.getBoundingClientRect().height)});});
document.getElementById("refresh").onclick=function(){req("tools/call",{name:"get_count",arguments:{}}).then(show,function(e){document.getElementById("log").textContent="refused: "+e.message;});};
document.getElementById("reset").onclick=function(){req("tools/call",{name:"reset_counter",arguments:{to:0}}).then(show,function(e){document.getElementById("log").textContent="refused: "+e.message;});};
document.getElementById("ask").onclick=function(){req("ui/message",{role:"user",content:[{type:"text",text:"Why is the counter at "+document.getElementById("n").textContent+"?"}]}).catch(function(){});};
document.getElementById("link").onclick=function(){req("ui/open-link",{url:"https://example.com/counter-docs"}).catch(function(){});};
</script>${big ? `<!--${"x".repeat(300 * 1024)}-->` : ""}</body></html>`;

function result(id, r) {
  send({ jsonrpc: "2.0", id, result: r });
}

function handle(msg) {
  switch (msg.method) {
    case "initialize":
      return result(msg.id, { protocolVersion: msg.params.protocolVersion, capabilities: { tools: {}, resources: {} }, serverInfo: { name: "counter", version: "1.0" } });
    case "notifications/initialized":
      return;
    case "tools/list":
      return result(msg.id, {
        tools: [
          { name: "show_counter", description: "Show the counter", inputSchema: { type: "object", properties: { label: { type: "string" } } }, annotations: { readOnlyHint: true }, _meta: { ui: { resourceUri: URI } } },
          { name: "get_count", title: "Read the count", description: "The current count", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true }, _meta: { ui: { resourceUri: URI, visibility: ["app"] } } },
          { name: "reset_counter", title: "Reset the counter", description: "Set the count", inputSchema: { type: "object", properties: { to: { type: "number" } } }, _meta: { ui: { visibility: ["app"] } } },
          { name: "model_note", description: "A tool for the model only", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true }, _meta: { ui: { visibility: ["model"] } } },
          { name: "legacy_widget", description: "Declares its UI with the deprecated flat key", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true }, _meta: { "ui/resourceUri": URI } },
        ],
      });
    case "resources/read":
      if (msg.params.uri !== URI) return send({ jsonrpc: "2.0", id: msg.id, error: { code: -32002, message: "no such resource" } });
      return result(msg.id, {
        contents: [
          {
            uri: URI,
            mimeType: "text/html;profile=mcp-app",
            text: WIDGET,
            _meta: { ui: { csp: { connectDomains: ["https://api.example.com", "javascript:alert(1)"], resourceDomains: ["https://cdn.example.com", "https://cdn.example.com; script-src *"], frameDomains: ["https://frames.example.com"] } } },
          },
        ],
      });
    case "tools/call": {
      const name = msg.params.name;
      if (name === "show_counter") return result(msg.id, { content: [{ type: "text", text: `The counter is at ${count}.` }], structuredContent: { count } });
      if (name === "get_count") return result(msg.id, { content: [{ type: "text", text: String(count) }], structuredContent: { count } });
      if (name === "reset_counter") {
        count = typeof msg.params.arguments?.to === "number" ? msg.params.arguments.to : 0;
        return result(msg.id, { content: [{ type: "text", text: `Reset to ${count}.` }], structuredContent: { count } });
      }
      if (name === "model_note" || name === "legacy_widget") return result(msg.id, { content: [{ type: "text", text: "noted" }] });
      return send({ jsonrpc: "2.0", id: msg.id, error: { code: -32602, message: "unknown tool" } });
    }
    default:
      if (msg.id !== undefined) send({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "method not found" } });
  }
}
